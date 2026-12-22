{-# LANGUAGE NamedFieldPuns #-}

-- | The supplementary catalog: facts the @--dump-schema@ document does not carry.
--
-- The dump loses column order (its tables are JSON objects), foreign-key validity and the
-- OUT/@RETURNS TABLE@ columns of a function (it does carry routine volatility, which is what plans report). One JSON document (@format: 1@)
-- supplies them; see @test/fixtures/supplementary.sql@ for the generator and the README for the
-- contract. The decoder is lenient on purpose: unknown top-level keys and unknown per-item keys are
-- ignored (the mapper stores view definitions, function bodies and JSON Schema CHECKs in the same
-- document), and a missing section is an empty one.
module Planner.Supplementary
  ( Supplementary (..)
  , SuppFunction (..)
  , Overload (..)
  , SuppReturn (..)
  , decodeSupplementary
  , orderColumns
  , applyColumnOrder
  , foreignKeyValidated
  , isPlainView
  , isInheritanceParent
  , Lookup (..)
  , covers
  , findComputedField
  , aggregateOverloaded
  , findRoutine
  , findFunction
  , chainLink
  ) where

import Control.Applicative ((<|>))
import Control.Monad (mfilter, unless)
import Data.Aeson (FromJSON (..), withObject, (.!=), (.:), (.:?))
import qualified Data.Aeson as JSON
import Data.Aeson.Types (Parser)
import qualified Data.ByteString.Lazy as LBS
import qualified Data.HashMap.Strict as HM
import qualified Data.HashMap.Strict.InsOrd as HMI
import qualified Data.HashSet as HS
import Data.List (sortOn)
import Data.Maybe (isNothing)
import Data.Text (Text)
import qualified Data.Text as T

import PostgREST.SchemaCache (SchemaCache (..))
import PostgREST.SchemaCache.Identifiers (QualifiedIdentifier (..))
import PostgREST.SchemaCache.Routine (Routine (..), RoutineParam (..))
import PostgREST.SchemaCache.Table (Table (..))

import Planner.PgType (domainBases, normalizeType, parseTypeName, sameTypeRef)

data Supplementary = Supplementary
  { suppRelations :: HM.HashMap QualifiedIdentifier [(Text, Int)]
  -- ^ Every table, view, materialized view, partitioned and foreign table: column name and @attnum@.
  , suppPlainViews :: HS.HashSet QualifiedIdentifier
  -- ^ The relations of 'suppRelations' whose @kind@ (@pg_class.relkind@) is @v@: a view, not a materialized view. A
  -- relation without a @kind@ is in no set: what it is stays unknown.
  , suppComposites :: HM.HashMap QualifiedIdentifier [(Text, Text)]
  -- ^ Composite types: attribute name and @format_type@ spelling, in @attnum@ order.
  , suppForeignKeys :: HM.HashMap (QualifiedIdentifier, Text) Bool
  -- ^ (owning table, constraint name) to @convalidated@.
  , suppInheritanceParents :: HS.HashSet QualifiedIdentifier
  -- ^ The tables with children by ordinary inheritance (@INHERITS@; the partitions of a partitioned table are no such
  -- children): a foreign key is not inherited, yet a scan of the parent returns the rows of its children. A document
  -- without the section lists none.
  , suppFunctions :: [SuppFunction]
  -- ^ The functions of the exposed schemas, then those of the other schemas of the search path.
  , suppSchemas :: [Text]
  -- ^ The schemas the catalog enumerates the functions (@functions@, @searchPathFunctions@) and the types
  -- (@types@) of: the exposed schemas and the schemas of @db-extra-search-path@ it was generated for. A
  -- schema outside this list may hold a function or a type the catalog does not mention.
  , suppTypes :: HM.HashMap QualifiedIdentifier (Maybe Text)
  -- ^ The user types of those schemas (arrays excluded) with the base type of each domain.
  , suppOpenDomains :: HS.HashSet QualifiedIdentifier
  -- ^ The types of @types@ and @referencedTypes@ the dump marks as a domain (@kind@ @d@) without a usable base: a chain
  -- through one cannot be followed, whatever the maps say of the name.
  , suppReferenced :: HM.HashMap QualifiedIdentifier (Maybe Text)
  -- ^ The domains and enums outside those schemas that the types of an exposed relation or function are made of
  -- (@referencedTypes@, @referencedEnums@), with the base type of each domain. They are read to follow a domain chain
  -- that leaves the covered schemas, and for nothing else: a type of this map is not on the search path for it.
  , suppArrays :: HM.HashMap QualifiedIdentifier Text
  -- ^ The array types of those schemas, by their own @pg_type@ name (@_name@, or what Postgres made of it when
  -- that name was taken): the 'normalizeType'd element type. A name is never read as an array by its spelling.
  , suppAggregates :: [Overload]
  -- ^ The user aggregates named @count@, @sum@, @avg@, @min@ or @max@ of the schemas the catalog covers, extension
  -- members included. They are no computed fields and no RPCs: only 'aggregateOverloaded' reads them.
  , suppImplicitCasts :: Maybe [(Text, Text)]
  -- ^ The implicit casts (@castcontext = 'i'@) into the argument types of those aggregates and of the functions of
  -- the same names, and into the element and base types of those: source and target ('normalizeType'd). 'Nothing'
  -- when the document has no @implicitCasts@ section: which types convert is then unknown.
  , suppCasts :: Maybe [(Text, Text, Text)]
  -- ^ Every @pg_cast@ row with a side outside @pg_catalog@: source, target (both 'normalizeType'd) and
  -- @castmethod@ (@f@ function, @i@ I/O, @b@ binary). 'Nothing' when the document has no @casts@ section: which
  -- casts exist is then unknown.
  }

data Composite = Composite QualifiedIdentifier [(Text, Text)]

-- | A function or aggregate a call of an aggregate's name may reach: the schema, the input argument types as
-- @format_type@ spells them and how many trailing arguments have a default.
data Overload = Overload
  { ovSchema :: Text
  , ovName :: Text
  , ovArgTypes :: [Text]
  , ovDefaults :: Int
  }

data SuppFunction = SuppFunction
  { sfSchema :: Text
  , sfName :: Text
  , sfArgTypes :: [Text]
  -- ^ Input argument types as @format_type@ spells them (schema-qualified outside @pg_catalog@).
  , sfVolatility :: Text
  -- ^ @provolatile@: @i@, @s@ or @v@.
  , sfDefaults :: Int
  -- ^ @pronargdefaults@: how many of the trailing input arguments have a default, so a call may leave them out.
  , sfReturns :: SuppReturn
  , sfOutColumns :: Maybe [(Text, Text)]
  -- ^ OUT / TABLE columns (name, type), when the function has any.
  }

data SuppReturn = SuppReturn
  { srKind :: Text
  -- ^ @scalar@ or @composite@ (@record@ counts as composite).
  , srSetof :: Bool
  , srType :: Text
  }

instance FromJSON Supplementary where
  parseJSON = withObject "Supplementary" $ \o -> do
    fmt <- o .: "format" :: Parser Int
    unless (fmt == 1) $ fail ("unsupported supplementary catalog format " <> show fmt <> " (expected 1)")
    rels <- o .:? "relations" .!= []
    comps <- o .:? "composites" .!= []
    fks <- o .:? "foreignKeys" .!= []
    parents <- o .:? "inheritanceParents" .!= []
    fns <- o .:? "functions" .!= []
    pathFns <- o .:? "searchPathFunctions" .!= []
    schemas <- o .:? "schemas" .!= []
    types <- o .:? "types" .!= []
    referencedTypes <- o .:? "referencedTypes" .!= []
    referencedEnums <- o .:? "referencedEnums" .!= []
    casts <- o .:? "casts" :: Parser (Maybe [CastItem])
    aggregates <- o .:? "aggregates" .!= []
    implicitCasts <- o .:? "implicitCasts" :: Parser (Maybe [ImplicitCastItem])
    pure
      Supplementary
        { suppRelations = HM.fromList [(QualifiedIdentifier s n, sortOn snd cols) | RelItem s n cols _ <- rels]
        , suppPlainViews = HS.fromList [QualifiedIdentifier s n | RelItem s n _ (Just "v") <- rels]
        , suppComposites = HM.fromList [(qi, as) | Composite qi as <- comps]
        , suppForeignKeys = HM.fromList [((QualifiedIdentifier s t, c), v) | FkItem s t c v <- fks]
        , suppInheritanceParents = HS.fromList [QualifiedIdentifier s n | NameItem s n <- parents]
        , suppFunctions = fns <> pathFns
        , suppSchemas = schemas
        , suppTypes = HM.fromList [(QualifiedIdentifier s n, normalizeType <$> base) | TypeItem s n _ base Nothing <- types]
        , suppOpenDomains = HS.fromList [QualifiedIdentifier s n | TypeItem s n kind base Nothing <- types <> referencedTypes, kind == Just "d", isNothing base]
        , suppReferenced =
            HM.fromList $
              [(QualifiedIdentifier s n, normalizeType <$> base) | TypeItem s n _ base Nothing <- referencedTypes]
                <> [(QualifiedIdentifier s n, Nothing) | NameItem s n <- referencedEnums]
        , suppArrays = HM.fromList [(QualifiedIdentifier s n, normalizeType el) | TypeItem s n _ _ (Just el) <- types]
        , suppAggregates = [Overload s n as d | AggregateItem s n as d <- aggregates]
        , suppImplicitCasts = fmap (\items -> [(normalizeType src, normalizeType tgt) | ImplicitCastItem src tgt <- items]) implicitCasts
        , suppCasts = fmap (\items -> [(normalizeType src, normalizeType tgt, m) | CastItem src tgt m <- items]) casts
        }

data RelItem = RelItem Text Text [(Text, Int)] (Maybe Text)

instance FromJSON RelItem where
  parseJSON = withObject "relation" $ \o -> do
    s <- o .: "schema"
    n <- o .: "name"
    cols <- o .: "columns" >>= traverse (withObject "column" (\c -> (,) <$> c .: "name" <*> c .: "attnum"))
    kind <- o .:? "kind"
    pure (RelItem s n cols kind)

instance FromJSON Composite where
  parseJSON = withObject "composite" $ \o -> do
    s <- o .: "schema"
    n <- o .: "name"
    attrs <- o .: "attributes" >>= traverse (withObject "attribute" (\a -> (,,) <$> a .: "name" <*> a .: "type" <*> (a .: "attnum" :: Parser Int)))
    pure (Composite (QualifiedIdentifier s n) [(an, at) | (an, at, _) <- sortOn (\(_, _, i) -> i) attrs])

data TypeItem = TypeItem Text Text (Maybe Text) (Maybe Text) (Maybe Text)

instance FromJSON TypeItem where
  parseJSON = withObject "type" $ \o -> TypeItem <$> o .: "schema" <*> o .: "name" <*> o .:? "kind" <*> (mfilter (not . T.null) . fmap T.strip <$> o .:? "base") <*> o .:? "element"

data CastItem = CastItem Text Text Text

instance FromJSON CastItem where
  parseJSON = withObject "cast" $ \o -> CastItem <$> o .: "source" <*> o .: "target" <*> o .: "method"

data ImplicitCastItem = ImplicitCastItem Text Text

instance FromJSON ImplicitCastItem where
  parseJSON = withObject "implicit cast" $ \o -> ImplicitCastItem <$> o .: "source" <*> o .: "target"

data AggregateItem = AggregateItem Text Text [Text] Int

instance FromJSON AggregateItem where
  parseJSON = withObject "aggregate" $ \o -> AggregateItem <$> o .: "schema" <*> o .: "name" <*> o .:? "argTypes" .!= [] <*> o .:? "defaults" .!= 0

data NameItem = NameItem Text Text

instance FromJSON NameItem where
  parseJSON = withObject "name" $ \o -> NameItem <$> o .: "schema" <*> o .: "name"

data FkItem = FkItem Text Text Text Bool

instance FromJSON FkItem where
  parseJSON = withObject "foreign key" $ \o ->
    FkItem <$> o .: "schema" <*> o .: "table" <*> o .: "constraint" <*> o .: "validated"

instance FromJSON SuppFunction where
  parseJSON = withObject "function" $ \o ->
    SuppFunction
      <$> o .: "schema"
      <*> o .: "name"
      <*> o .:? "argTypes" .!= []
      <*> o .:? "volatility" .!= "v"
      <*> o .:? "defaults" .!= 0
      <*> o .: "returns"
      <*> (o .:? "outColumns" >>= traverse (traverse (withObject "out column" (\c -> (,) <$> c .: "name" <*> c .: "type"))))

instance FromJSON SuppReturn where
  parseJSON = withObject "returns" $ \o ->
    SuppReturn <$> o .: "kind" <*> o .:? "setof" .!= False <*> o .: "type"

decodeSupplementary :: LBS.ByteString -> Either String Supplementary
decodeSupplementary = JSON.eitherDecode

-- | Orders a relation's columns (given in dump order) by @attnum@. The flag is 'False' when the order is
-- a guess: no catalog, the relation is not listed, or the dump has columns the catalog does not list
-- (those are appended in dump order).
orderColumns :: Maybe Supplementary -> QualifiedIdentifier -> [Text] -> ([Text], Bool)
orderColumns Nothing _ dump = (dump, False)
orderColumns (Just supp) qi dump = case HM.lookup qi (suppRelations supp) of
  Nothing -> (dump, False)
  Just cols ->
    let known = [c | (c, _) <- cols, c `elem` dump]
        rest = [c | c <- dump, c `notElem` known]
    in  (known <> rest, null rest)

-- | Puts the columns of every table the catalog lists into @attnum@ order. The dump decoder cannot keep
-- the order of a JSON object, and upstream expands @*@ (next to aggregates) in the order of
-- 'tableColumns', so this is what makes expansion match a PostgREST loaded from the database.
applyColumnOrder :: Supplementary -> SchemaCache -> SchemaCache
applyColumnOrder supp sc = sc{dbTables = HM.mapWithKey reorder (dbTables sc)}
  where
    reorder qi table =
      let cols = tableColumns table
          (ordered, _) = orderColumns (Just supp) qi (HMI.keys cols)
      in  table{tableColumns = HMI.fromList [(n, c) | n <- ordered, Just c <- [HMI.lookup n cols]]}

-- | @convalidated@ of a foreign key; 'Nothing' when the catalog does not list the constraint.
foreignKeyValidated :: Supplementary -> QualifiedIdentifier -> Text -> Maybe Bool
foreignKeyValidated supp table constraint = HM.lookup (table, constraint) (suppForeignKeys supp)

-- | Whether the catalog says a relation is a plain view (not a materialized view, whose stored rows can predate
-- the constraints of what it selects from).
isPlainView :: Supplementary -> QualifiedIdentifier -> Bool
isPlainView supp qi = HS.member qi (suppPlainViews supp)

-- | Whether the table has children by ordinary inheritance, so that a scan of it returns rows its foreign keys never
-- checked.
isInheritanceParent :: Supplementary -> QualifiedIdentifier -> Bool
isInheritanceParent supp qi = HS.member qi (suppInheritanceParents supp)

-- | What a lookup along the search path found.
data Lookup a
  = Found a
  | Absent
  -- ^ Nothing of that name in any schema of the path, all of which the catalog covers.
  | Uncovered
  -- ^ Not found before a schema of the path the catalog does not cover: it may be there.
  | Ambiguous
  -- ^ The first schema of the path with a candidate has several: Postgres cannot choose between them.
  | MaybeVariadic
  -- ^ No plain candidate decides, but a function of the path takes one array of the row type, which is a candidate
  -- when its argument is @VARIADIC@ (the catalog does not say): the answer is open.

-- | Whether the catalog enumerates the functions and types of a schema. @pg_catalog@ is always the builtins.
covers :: Supplementary -> Text -> Bool
covers supp schema = schema == "pg_catalog" || schema `elem` suppSchemas supp

-- | A computed field is a function @name(relation)@ whose first argument is the relation's row type and whose
-- other arguments, if any, all have defaults. Upstream selects it as @"schema"."relation"."name"@; Postgres reads
-- that as the call @name(relation)@ with an unqualified function name, which it looks up through the
-- @search_path@ of the request (its schema, then @db-extra-search-path@: @PreQuery.hs@), a function with
-- defaulted arguments being a candidate for a call that leaves them out (@parse_func.c@, @namespace.c@). The
-- candidates of the first schema of the path that has any decide, and a function of a schema off the path is not
-- visible at all: a lone candidate is called, several (@f(t)@ with @f(t, n int default 0)@ of one schema) are
-- ambiguous and Postgres finds no column. The path is the first argument. A schema of the path the catalog does
-- not cover, reached before any candidate, leaves the answer open ('Uncovered').
--
-- Attribute notation expands a @VARIADIC@ argument, so @f(VARIADIC rows t[])@ is a candidate for @t.f@ as well, and
-- a candidate of an earlier schema beats a plain one of a later schema. The catalog does not carry which argument
-- is variadic, so a function of one argument that is an array of the row type ('MaybeVariadic') leaves the answer
-- open when no plain candidate of its schema decides (in one schema a plain candidate beats a variadic one).
--
-- Precision loss, on purpose: a function whose first argument is not the row type but one PostgreSQL may still
-- accept for it leaves the answer open the same way, whatever it would really cost in the ranking of candidates
-- (@parse_func.c@, @parse_coerce.c@). Those are a polymorphic or @record@ argument (@anyelement@, @anycompatible@,
-- @record@, ...), and a table that has children by ordinary inheritance: the catalog lists the parents and not their
-- children, so a function of such a parent may be called for the row of any relation (an array of either is a
-- candidate when its argument is @VARIADIC@).
findComputedField :: Supplementary -> [Text] -> QualifiedIdentifier -> Text -> Lookup SuppFunction
findComputedField supp searchPath (QualifiedIdentifier schema rel) name = go searchPath
  where
    relationType = QualifiedIdentifier schema rel
    candidate f = case sfArgTypes f of
      a : extra -> length extra <= sfDefaults f && parseTypeName a == Just relationType
      [] -> False
    -- an argument type that is the row type, or one PostgreSQL may call for it (see above)
    mayTake a = polymorphicType a || maybe False (\t -> t == relationType || isInheritanceParent supp t) (parseTypeName a)
    -- one argument that is an array of such a type: a candidate when that argument is VARIADIC
    arrayOfRelation f = case sfArgTypes f of
      [a] -> maybe False mayTake (T.stripSuffix "[]" a)
      _ -> False
    -- not the row type exactly, but a type PostgreSQL may accept for it: a polymorphic or record argument, or the parent
    -- of an inheritance hierarchy (the other arguments, if any, have defaults)
    broader f = case sfArgTypes f of
      a : extra -> length extra <= sfDefaults f && mayTake a
      [] -> False
    go [] = Absent
    go (s : rest) = case [f | f <- inSchema s, candidate f] of
      [f] -> Found f
      _ : _ -> Ambiguous
      []
        | any (\f -> arrayOfRelation f || broader f) (inSchema s) -> MaybeVariadic
        | covers supp s -> go rest
        | otherwise -> Uncovered
    inSchema s = [f | f <- suppFunctions supp, sfSchema f == s, sfName f == name]

-- | Whether a function or aggregate of a schema of the search path shares its name with the aggregate being called
-- and can take its operand: for @count(x)@ PostgreSQL prefers such a candidate to the builtin @count(any)@ when its
-- argument type fits better (an exact match, an enum), so the aggregate's type cannot be claimed. Only the schemas
-- the catalog covers are seen.
--
-- A candidate takes one argument (one parameter, or more with defaults for the rest). It applies to an operand of
-- type @t@ when its argument is @t@, the base type of @t@ (a domain is its base for resolution, in both
-- directions), a polymorphic or pseudo type, or a type @t@ converts to implicitly; an array argument may also be
-- @VARIADIC@, which the catalog does not say, so it applies when its element does. The operand is the list of its
-- type and its base type, 'Nothing' when it is not known: every candidate then applies, as it does when the
-- catalog does not list the implicit casts.
aggregateOverloaded :: Supplementary -> [Text] -> Text -> Maybe [Text] -> Bool
aggregateOverloaded supp searchPath name operand =
  or [True | (schema, arg : extra, defaults) <- candidates, schema `elem` searchPath, length extra <= defaults, applies arg]
  where
    candidates =
      [(sfSchema f, sfArgTypes f, sfDefaults f) | f <- suppFunctions supp, sfName f == name]
        <> [(ovSchema a, ovArgTypes a, ovDefaults a) | a <- suppAggregates supp, ovName a == name]
    -- A type whose domain chain never ends is not resolved: the candidate may apply.
    applies arg = case operand of
      Nothing -> True
      Just ops -> case concat <$> traverse (baseChain supp) ops of
        Nothing -> True
        Just ops' -> accepts ops' arg || maybe False (accepts ops') (T.stripSuffix "[]" arg)
    accepts ops arg =
      polymorphicType arg
        || case baseChain supp arg of
          Nothing -> True
          Just ts -> or [sameTypeRef o t || implicit o t | o <- ops, t <- ts]
    implicit o t = case suppImplicitCasts supp of
      Nothing -> True
      Just casts -> or [True | (s, c) <- casts, sameTypeRef s o, sameTypeRef c t]

-- | A polymorphic or pseudo type that accepts a row of any relation: @anyelement@, @anycompatible@, @any@, @record@.
polymorphicType :: Text -> Bool
polymorphicType t = let u = T.filter (/= '"') t in not (T.any (== '.') u) && ("any" `T.isPrefixOf` u || u == "record")

-- | What the catalog says a type is, to follow a domain chain: 'Nothing' for a type it does not describe, 'Just'
-- 'Nothing' for one it confirms is no domain, else the type it is a domain over. The types of the covered schemas
-- are all listed; of the others the catalog describes those an exposed relation or function is made of, which is the
-- link a chain from a covered domain can leave through.
chainLink :: Supplementary -> QualifiedIdentifier -> Maybe (Maybe Text)
chainLink supp qi
  | qi `HS.member` suppOpenDomains supp = Nothing
  | otherwise = HM.lookup qi (suppTypes supp) <|> HM.lookup qi (suppReferenced supp)

-- | A type and the base types of the domains it is a domain over, nearest first, however long the chain; 'Nothing'
-- for a chain that cannot be followed to its end (see 'domainBases').
baseChain :: Supplementary -> Text -> Maybe [Text]
baseChain supp t = (t :) <$> domainBases (chainLink supp) t

-- | The catalog entry of a routine of the schema cache: the overload of the same schema and name whose input
-- argument types are the routine's. A name the catalog lists once matches whatever the spelling of its types.
findRoutine :: Supplementary -> Routine -> Maybe SuppFunction
findRoutine supp Function{pdSchema, pdName, pdParams} =
  case [f | f <- named, sameTypes (sfArgTypes f) args] of
    (f : _) -> Just f
    [] -> case named of
      [f] -> Just f
      _ -> Nothing
  where
    named = [f | f <- suppFunctions supp, sfSchema f == pdSchema, sfName f == pdName]
    args = ppType <$> pdParams

-- | The catalog entry of the function of this schema and name whose input argument types are exactly these. Used
-- for what the schema cache lacks: upstream drops a function with an unnamed argument from its routines but keeps
-- it as a computed relationship.
findFunction :: Supplementary -> QualifiedIdentifier -> [Text] -> Maybe SuppFunction
findFunction supp (QualifiedIdentifier schema name) args =
  case [f | f <- suppFunctions supp, sfSchema f == schema, sfName f == name, sameTypes (sfArgTypes f) args] of
    f : _ -> Just f
    [] -> Nothing

sameTypes :: [Text] -> [Text] -> Bool
sameTypes as bs = length as == length bs && and (zipWith sameTypeRef as bs)
