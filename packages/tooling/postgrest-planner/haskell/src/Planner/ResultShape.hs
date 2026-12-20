{-# LANGUAGE LambdaCase #-}
{-# LANGUAGE NamedFieldPuns #-}

-- | The result shape of a plan: what the printer needs to type a response.
--
-- 'planShape' adds @form@, @shape@ and @degraded@ to the summary of a plan. @shape.fields@ describes the
-- root relation of reads and of mutations that return the representation: one entry per output column
-- with its name, normalised type, nullability and provenance.
--
-- A select item is evaluated the way @pgFmtSelectItem@ emits it (upstream @Query/SqlFragment.hs@):
-- expression (column, JSON path, representation) -> field cast -> aggregate -> aggregate cast. Names
-- follow upstream @addAliases@ (@Plan.hs@): alias, else the aggregate's name, else the last JSON key
-- (already set as the alias upstream), else the field name.
--
-- @shape.embeds@ lists the embeds of a node in the order PostgREST emits them (after the fields), each with
-- its own @shape@. A to-one embed is nullable unless one of the rules in 'embedEntry' proves a row; a
-- to-one spread merges its fields into the parent with that nullability ORed in, a to-many spread merges
-- arrays. Aggregates inside a to-one spread are hoisted by upstream to the nearest non-spread ancestor
-- (@hoistSpreadAggFunctions@); 'spreadFields' reads them back from that ancestor's @rsSpreadSel@.
--
-- An RPC plan adds @rpc@ (function, volatility from the supplementary catalog, and the @source@ of its rows:
-- a relation, a composite type or the @RETURNS TABLE@ columns). Its rows are function rows: every field is
-- nullable (a function can return rows the table constraints would refuse) and so is every first-level
-- to-one embed, with the reason @function-rows@ (@filtered@ or @nested-inner@ when the embed's own row can go
-- away); the embed keeps @fkProven@ for a printer that can trace the function. Scalar returns have no rows: @shape@ and @source@ are @null@. The rows of a computed relationship
-- are function rows too: its fields and its first-level to-one embeds are nullable with the same reason.
--
-- @filters@ lists the target of every filter of the plan ('filtersOf'): the column it tests, or the embed
-- that @embed=is.null@ tests.
module Planner.ResultShape
  ( planShape
  , selectOutputName
  ) where

import Data.Aeson (Value (..), object, (.=))
import Data.Aeson.Types (Pair)
import qualified Data.Aeson.KeyMap as KM
import Data.Either (isRight)
import qualified Data.HashMap.Strict as HM
import qualified Data.HashMap.Strict.InsOrd as HMI
import qualified Data.HashSet as HS
import Data.List (find, nub, sort)
import Data.Maybe (fromMaybe, isJust, isNothing, listToMaybe, maybeToList)
import Control.Applicative ((<|>))
import Control.Monad (guard)
import Data.Text (Text)
import qualified Data.Text as T
import Data.Tree (Tree (..))
import Text.Read (readMaybe)

import PostgREST.ApiRequest (ApiRequest (..))
import PostgREST.ApiRequest.Preferences (PreferRepresentation (..), Preferences (..))
import PostgREST.ApiRequest.QueryParams (QueryParams (..))
import PostgREST.ApiRequest.Types (AggregateFunction (..), JoinType (..), JsonOperand (..), JsonOperation (..), LogicOperator (..), SelectItem (..))
import PostgREST.Plan (ActionPlan (..), CrudPlan (..), DbActionPlan (..))
import PostgREST.Plan.CallPlan (CallPlan (..))
import qualified PostgREST.Plan.MutatePlan as MP
import qualified PostgREST.Plan.ReadPlan as RP
import PostgREST.Plan.Types (CoercibleField (..), CoercibleFilter (..), CoercibleLogicTree (..), CoercibleOrderTerm (..), CoercibleSelectField (..), RelSelectField (..), SpreadSelectField (..), SpreadType (..))
import PostgREST.RangeQuery (allRange, hasLimitZero, rangeOffset)
import PostgREST.SchemaCache (SchemaCache (..))
import PostgREST.SchemaCache.Identifiers (QualifiedIdentifier (..))
import PostgREST.SchemaCache.Relationship (Cardinality (..), Junction (..), Relationship (..), relIsToOne)
import PostgREST.SchemaCache.Routine (FuncVolatility (..), MediaHandler (..), PgType (..), RetType (..), Routine (..), RoutineParam (..), RoutineMap, funcReturnsSingleComposite)
import PostgREST.SchemaCache.Table (Column (..), Table (..))

import Planner.PgType (aggregateType, domainBases, hasBuiltinArray, isBuiltinType, isSqlTypeAlias, normalizeType, parseTypeName, sameTypeRef, typeSpelling)
import Planner.Supplementary (Lookup (..), SuppFunction (..), SuppReturn (..), Supplementary (..), aggregateOverloaded, chainLink, covers, findComputedField, findFunction, findRoutine, foreignKeyValidated, isInheritanceParent, isPlainView, orderColumns)

-- | @form@, @shape@, @rpc@, @filters@ and @degraded@ for a plan. Plans that return no rows of a relation
-- (inspection, relation/routine info, mutations without a representation, scalar RPCs) have @shape: null@.
planShape :: [Text] -> SchemaCache -> Maybe Supplementary -> ApiRequest -> ActionPlan -> [Pair]
planShape searchPath sc supp apiReq = \case
  Db (DbCrud _ crud) -> crudShape crud
  _ -> result Nothing Nothing Nothing [] Nothing ([], [])
  where
    ctx = Ctx (dbTables sc) (dbRoutines sc) supp Nothing (knownTypes sc supp) searchPath
    selectTree = qsSelect (iQueryParams apiReq)

    crudShape = \case
      WrappedReadPlan{wrReadPlan, crudQi, wrHandler} -> rowset (custom wrHandler) False crudQi wrReadPlan []
      MutateReadPlan{mrReadPlan, mrMutatePlan, crudQi, mrHandler}
        | preferRepresentation (iPreferences apiReq) == Just Full -> rowset (custom mrHandler) True crudQi mrReadPlan (mutationWhere mrMutatePlan)
        | otherwise -> result Nothing (Just "none") Nothing [] Nothing (filtersOf ctx ctx crudQi (mutationWhere mrMutatePlan) mrReadPlan)
      CallReadPlan{crReadPlan, crCallPlan = FunctionCall{funCScalar, funCSetOfScalar}, crProc, crHandler}
        | funCScalar -> rpc h "single-scalar" crReadPlan crProc
        | funCSetOfScalar -> rpc h "setof-scalar" crReadPlan crProc
        | funcReturnsSingleComposite crProc -> rpc h "single-composite" crReadPlan crProc
        | otherwise -> rpc h "rowset" crReadPlan crProc
        where
          h = custom crHandler

    -- A custom media handler (a table's @*/*@ or @application/json@ aggregate, upstream @Negotiate.hs@) writes the
    -- body itself (@handlerF@): it is not the relational result the plan reads. The vnd.pgrst types cannot be
    -- overridden and the other handlers are builtin: they keep their shape.
    custom = \case
      CustomFunc fn _ -> Just fn
      _ -> Nothing

    -- The filters of a mutation are @qsFiltersRoot@ followed by one tree per @qsLogic@ entry (@mutatePlan@). That
    -- includes the trees that name an embed (@embed.or=(...)@), resolved against the mutated table: the read
    -- plan carries them on the embed, which is where they are reported.
    mutationWhere mp =
      let logic = qsLogic (iQueryParams apiReq)
          (filters, trees) = splitAt (length (MP.where_ mp) - length logic) (MP.where_ mp)
      in  filters <> [t | ((path, _), t) <- zip logic trees, null path]

    -- @isWrite@: the read plan of a mutation (upstream reads its embeds from the physical tables, under the
    -- statement's snapshot, so a row the statement writes is invisible to them: a to-one embed of the mutated
    -- relation can be missing even when its key holds, see 'embedHidden'). @rootWhere@: the filters of the
    -- mutation itself, which upstream keeps in the mutate plan.
    rowset handler isWrite rel tree rootWhere =
      let env = Env ctx (if isWrite then Just rel else Nothing)
          -- the rows of a mutation have what @RETURNING@ gives, not the columns of the table
          (fields, notes) = if isWrite then mutationFields ctx selectTree tree rel else rootFields ctx selectTree tree rel
          embeds = childEmbeds env (Parent [] [] Nothing selectTree False) Nothing tree
          shape = object ["relation" .= qiJSON rel, "fields" .= (fieldJSON <$> fields), "embeds" .= (emJSON <$> embeds)]
      in  result handler (Just "rowset") (Just shape) (notes <> concatMap emNotes embeds) Nothing (filtersOf ctx ctx rel rootWhere tree)

    -- The rows of a function come from its return type, not from the relation upstream reads the plan
    -- against (@Plan.hs@ @callReadPlan@ names it @<function schema>.<return type name>@, which is another
    -- table for a composite of a different schema and no table at all for @RETURNS TABLE@).
    rpc handler form tree proc =
      let RpcRows{rrRel, rrRows, rrSource, rrNotes} = rpcRows ctx proc
          info =
            object
              [ "function" .= qiJSON (QualifiedIdentifier (pdSchema proc) (pdName proc))
              , "volatility" .= routineVolatility proc
              , "source" .= rrSource
              ]
          rootCtx = ctx{cxRows = Just rrRows}
          filters = filtersOf rootCtx ctx (fromMaybe (QualifiedIdentifier "pg_catalog" "record") rrRel) [] tree
          notes0 = rrNotes
      in  case rrRel of
            Nothing -> result handler (Just form) Nothing notes0 (Just info) filters
            Just rel ->
              let env = Env ctx Nothing
                  (fields, notes) = rootFields rootCtx selectTree tree rel
                  embeds = childEmbeds env (Parent [] [] Nothing selectTree True) Nothing tree
                  upstreamRel = QualifiedIdentifier (pdSchema proc) (qiName rel)
                  mismatch = ["rpc-embed-relation:" <> qualified rel | not (null embeds), upstreamRel /= rel, not (isRecord rel)]
                  shape = object ["relation" .= qiJSON rel, "fields" .= (fieldJSON <$> fields), "embeds" .= (emJSON <$> embeds)]
              in  result handler (Just form) (Just shape) (notes0 <> notes <> concatMap emNotes embeds <> mismatch) (Just info) filters

    -- With a custom media handler (@Just@ its function) the body is unknown: no form, no shape and no note about
    -- either, only the handler. The request's filters and the function an RPC calls are still what they are.
    result :: Maybe QualifiedIdentifier -> Maybe Text -> Maybe Value -> [Text] -> Maybe Value -> ([Value], [Text]) -> [Pair]
    result handler form shape notes info (filters, filterNotes) =
      case handler of
        Nothing -> ["form" .= form, "shape" .= shape, "rpc" .= info, "filters" .= filters, "degraded" .= nub (notes <> filterNotes)]
        Just fn -> ["form" .= Null, "shape" .= Null, "rpc" .= info, "filters" .= filters, "degraded" .= nub (("media-handler:" <> qualified fn) : filterNotes)]

isRecord :: QualifiedIdentifier -> Bool
isRecord = (== QualifiedIdentifier "pg_catalog" "record")

data Ctx = Ctx
  { cxTables :: HM.HashMap QualifiedIdentifier Table
  , cxRoutines :: RoutineMap
  , cxSupp :: Maybe Supplementary
  , cxRows :: Maybe Rows
  -- ^ Set for the root of an RPC plan: where its columns come from. Embeds resolve against their tables.
  , cxTypes :: HM.HashMap QualifiedIdentifier TypeInfo
  -- ^ The user types the schema dump and the catalog know, with the base type of each domain (see 'knownTypes').
  , cxSearchPath :: [Text]
  -- ^ The search path of the request: its schema, then @db-extra-search-path@ (upstream @PreQuery.hs@).
  }

-- | The rows of a function.
data Rows
  = TableRows
  -- ^ The rows of a table or view: its columns, read as function rows.
  | AttrRows [(Text, Expr)]
  -- ^ The attributes of a composite type or the @OUT@ / @RETURNS TABLE@ columns, in order.
  | NoRows Text
  -- ^ Nothing is known about the columns (scalar return, or the catalog does not describe them).

-- | One output column.
data Field = Field
  { fName :: Text
  , fType :: Maybe Text
  , fBaseType :: Maybe Text
  -- ^ The base type of a domain, when it differs from 'fType'.
  , fNullable :: Bool
  , fProvenance :: Value
  , fRows :: Bool
  -- ^ Read straight from a function row: nullable because of that (reason @function-rows@).
  }

fieldJSON :: Field -> Value
fieldJSON f = object (("name" .= fName f) : valuePairs f)

-- | What a field and a filter target say about the value they read.
valuePairs :: Field -> [Pair]
valuePairs Field{fType, fBaseType, fNullable, fProvenance, fRows} =
  [ "pgType" .= fType
  , "nullable" .= fNullable
  , "provenance" .= fProvenance
  ]
    <> [("baseType" .= b) | Just b <- [fBaseType]]
    <> ["reason" .= str "function-rows" | fRows]

mkField :: Text -> Expr -> Field
mkField name Expr{eType, eBase, eNullable, eProv, eRows} = Field name eType eBase eNullable eProv eRows

-- | The value of a select item before its output name is attached.
data Expr = Expr
  { eType :: Maybe Text
  , eBase :: Maybe Text
  , eNullable :: Bool
  , eProv :: Value
  , eRows :: Bool
  -- ^ A function row's value, not yet changed by a JSON path or an aggregate.
  }

data Env = Env
  { evCtx :: Ctx
  , evWrite :: Maybe QualifiedIdentifier
  -- ^ The relation a mutation writes when the plan is the read plan of that mutation, @Nothing@ for a read.
  }

-- | Whether the statement of a mutation of @mutated@ can hide the row an embed of @target@ reads. Upstream reads
-- the embeds of a mutation from the physical tables (@WITH pgrst_source AS (<mutation>) SELECT ... FROM ...@), under
-- the snapshot of the statement: the rows it writes are invisible to those joins, so only an embed of the mutated
-- relation itself (a self-referential key, or a sibling row of the same statement) can miss its row. The rows of
-- any other table are visible, and a key proven by a validated NOT NULL foreign key finds its row, as in a read.
--
-- The schema cache has no view key dependencies, so what a view reads is unknown: a view on either side keeps the
-- embed nullable. A relation the cache does not know is treated alike. So is a table with children by ordinary
-- inheritance (when the catalog lists them): a scan of it returns the rows of its children, and the statement may be
-- writing one of those, whose table the parent does not name.
--
-- The same holds the other way round: a mutation directed at such a table writes the rows of its children too (an
-- update changes the key a child row joins another relation by, and the physical scan of that child still reads the
-- old one). The catalog lists the parents and not their children, so every embed of such a mutation is hidden.
-- Precision loss, on purpose: the embeds of a mutation of an inheritance parent that read no child are @write@ too.
embedHidden :: Ctx -> QualifiedIdentifier -> QualifiedIdentifier -> Bool
embedHidden Ctx{cxTables, cxSupp} mutated target =
  target == mutated
    || isViewOrUnknown mutated
    || isViewOrUnknown target
    || maybe False (\supp -> isInheritanceParent supp target || isInheritanceParent supp mutated) cxSupp
  where
    isViewOrUnknown qi = maybe True tableIsView (HM.lookup qi cxTables)

-- | Whether the join of a node of a mutation's read plan can miss the row the statement writes: the relation it
-- reads can be hidden (see 'embedHidden'), and so can what its relationship reads besides. A computed relationship
-- calls a function that can read any table, the written one included, whatever relation it returns (only a function
-- that returns one composite yields a row whatever it reads, and then only for a leaf: the row can be a composite of
-- NULLs when the function cannot see what the statement writes, and an @!inner@ child joined on its attributes finds
-- no row). A many-to-many embed reads its junction table too.
nodeHidden :: Ctx -> QualifiedIdentifier -> ReadPlanTree -> Bool
nodeHidden ctx mutated (Node rp kids) = embedHidden ctx mutated (RP.from rp) || case RP.relToParent rp of
  Just r@ComputedRelationship{} -> not (computedReturnsSingleComposite ctx r) || any ((== Just JTInner) . RP.relJoinType . rootLabel) kids
  Just Relationship{relCardinality = M2M Junction{junTable}} -> embedHidden ctx mutated junTable
  _ -> False

-- | Where a node sits: what its children need to name themselves and to know what encloses them.
data Parent = Parent
  { pIdPath :: [Text]
  -- ^ Identity path from the root (alias, else relationship name; spreads use the relationship name).
  , pOutPath :: [Text]
  -- ^ Result path of the parent's own value; a spread adds no segment, its fields land in the grand-parent.
  , pInherited :: Maybe Text
  -- ^ Why an enclosing to-one spread can be null (its values are merged into the parent, so they inherit it).
  , pSelect :: [Tree SelectItem]
  -- ^ The parsed select items below the parent (to tell whether a @*@ was written).
  , pFunctionRows :: Bool
  -- ^ The parent is the root of an RPC plan: its rows come from a function.
  }

-- | Where the entries of a to-one spread start in the @rsSpreadSel@ of the nearest non-spread ancestor.
data Hoist = Hoist
  { hSels :: [SpreadSelectField]
  , hOff :: Int
  }

data Emb = Emb
  { emJSON :: Value
  , emOutputs :: [[Text]]
  , emNotes :: [Text]
  }

-- | The fields of the root of a read or of a function call. Upstream (@readPlanToQuery@) selects @*@ when the
-- select and the forest of embeds are both empty (@/t?select=@), which is not an unexpanded @*@ of the request:
-- the order of the columns degrades the same way, but there is no @*@ to look for in the select tree.
rootFields :: Ctx -> [Tree SelectItem] -> ReadPlanTree -> QualifiedIdentifier -> ([Field], [Text])
rootFields ctx selectTree (Node rp forest) rel
  | null (RP.select rp) && null forest = expandStar ctx rel
  | otherwise = nodeFields ctx selectTree rp rel

-- | The fields of the rows of a mutation. An empty select with no embed is read as @*@ of what the statement
-- returns, not of the table: upstream (@Plan.hs@ @inferColsEmbedNeeds@) puts the primary key in @RETURNING@, as a
-- set of names (so sorted by name, not in the order of the key), and @returningF@ returns @1@ when the table has
-- no key (the column is named @?column?@).
mutationFields :: Ctx -> [Tree SelectItem] -> ReadPlanTree -> QualifiedIdentifier -> ([Field], [Text])
mutationFields ctx selectTree (Node rp forest) rel
  | null (RP.select rp) && null forest = (returnedKey ctx rel, [])
  | otherwise = nodeFields ctx selectTree rp rel

returnedKey :: Ctx -> QualifiedIdentifier -> [Field]
returnedKey ctx@Ctx{cxTables} rel = case HM.lookup rel cxTables of
  Nothing -> [mkField "*" (unresolvedExpr ("unknown relation " <> qualified rel))]
  Just table -> case sort (nub (tablePKCols table)) of
    [] -> [mkField "?column?" (Expr (Just "int4") Nothing False (object ["kind" .= str "constant", "value" .= str "1"]) False)]
    keys -> [columnField ctx rel col | k <- keys, Just col <- [HMI.lookup k (tableColumns table)]]

-- | The fields of a node that is not a to-one spread, and the notes they raise.
nodeFields :: Ctx -> [Tree SelectItem] -> RP.ReadPlan -> QualifiedIdentifier -> ([Field], [Text])
nodeFields ctx selectTree rp rel = (fields, notes <> starNotes ctx selectTree rel)
  where
    (fields, notes) = resolveSelect ctx rel (RP.select rp)

-- | Upstream expands a @*@ next to an aggregate itself, in the order of the schema cache.
starNotes :: Ctx -> [Tree SelectItem] -> QualifiedIdentifier -> [Text]
starNotes ctx selectTree rel = ["column-order:" <> qualified rel | requestsStar selectTree, not (columnOrderKnown ctx rel)]

requestsStar :: [Tree SelectItem] -> Bool
requestsStar = any isBareStar
  where
    isBareStar = \case
      Node SelectField{selField = ("*", []), selAggregateFunction = Nothing} _ -> True
      _ -> False

-- | The embeds of a node, in the order PostgREST emits them: the entries of its @relSelect@, each paired with
-- the child it describes (matched by @relAggAlias@: @updateNode@ reorders the forest, @relSelect@ follows
-- the reordered one). @myHoist@ is the hoisting context when the node is itself a to-one spread.
childEmbeds :: Env -> Parent -> Maybe Hoist -> ReadPlanTree -> [Emb]
childEmbeds env par myHoist (Node rp kids) = go (maybe 0 hOff myHoist + length (RP.select rp)) (pairKids (RP.relSelect rp) kids)
  where
    go _ [] = []
    go off ((sel, kid) : rest) = embedEntry env par (hoistFor sel off) sel kid : go (off + entryCount sel kid) rest
    hoistFor sel off = case (myHoist, sel) of
      (Just h, Spread{}) -> Just h{hOff = off}
      (Nothing, Spread{rsSpreadSel}) -> Just (Hoist rsSpreadSel 0)
      _ -> Nothing

type ReadPlanTree = Tree RP.ReadPlan

pairKids :: [RelSelectField] -> [ReadPlanTree] -> [(RelSelectField, ReadPlanTree)]
pairKids [] _ = []
pairKids (s : ss) ks = case break ((== rsAggAlias s) . RP.relAggAlias . rootLabel) ks of
  (before, k : after) -> (s, k) : pairKids ss (before <> after)
  _ -> pairKids ss ks

-- | How many entries a @relSelect@ entry adds to the @rsSpreadSel@ of an enclosing spread (a @*@ is one).
entryCount :: RelSelectField -> ReadPlanTree -> Int
entryCount JsonEmbed{} _ = 1
entryCount Spread{} (Node rp kids) = length (RP.select rp) + sum [entryCount s k | (s, k) <- pairKids (RP.relSelect rp) kids]

-- | Whether the rows of a read plan can be removed by the request itself: a filter, an offset or a limit of 0.
-- A computed field that returns a set removes the row too, in the order or in the select list: a set-returning function
-- in the ORDER BY or the projection of the subquery of an embed makes the row appear once per element, and none for an
-- empty set (a function the catalog does not tell, or may not be the one PostgreSQL calls, is treated as one).
-- The select list counts whatever the lookup resolves it to and whatever wraps it (a cast, a JSON path, an
-- aggregate): an item the planner leaves unresolved for another reason than a set is no less a set. So do the order
-- terms a to-many spread moves into its select list (@stExtraSelect@; @addToManyOrderSelects@ clears the order).
--
-- Precision loss, on purpose: a related order term (@order=child(col)@) counts, whatever its field is, and so does an
-- extra projection that keeps the qualifier of one: the field is read from the lateral alias of the child, which
-- exposes the columns that child selects, and any other name is looked up by PostgreSQL as a function of the whole row
-- of the alias, which this lookup does not model.
removesRows :: Ctx -> RP.ReadPlan -> Bool
removesRows ctx rp =
  not (null (RP.where_ rp))
    || (RP.range_ rp /= allRange && (hasLimitZero (RP.range_ rp) || rangeOffset (RP.range_ rp) > 0))
    || any (orderRemovesRows ctx rel) (RP.order rp)
    || any (selectRemovesRows ctx rel) (RP.select rp)
    || case RP.relSpread rp of
      Just ToManySpread{stExtraSelect} -> any (\(qualifier, sel) -> isJust qualifier || selectRemovesRows ctx rel sel) stExtraSelect
      _ -> False
  where
    rel = RP.from rp

-- | Whether an order term of a read of @rel@ can be a set-returning computed field.
orderRemovesRows :: Ctx -> QualifiedIdentifier -> CoercibleOrderTerm -> Bool
orderRemovesRows ctx rel = \case
  CoercibleOrderTerm{coField = CoercibleField{cfName}} -> fieldMaySet ctx rel cfName
  CoercibleOrderRelationTerm{} -> True

-- | Whether an item of the select list of a read of @rel@ can be a set-returning computed field. A star and the row
-- of a spread (a count over it) name no field.
selectRemovesRows :: Ctx -> QualifiedIdentifier -> CoercibleSelectField -> Bool
selectRemovesRows ctx rel CoercibleSelectField{csField = cf@CoercibleField{cfName, cfFullRow}}
  | cfFullRow || cfName == "*" = False
  | legacyCount ctx rel cf = False -- an aggregate, never a set
  | otherwise = fieldMaySet ctx rel cfName

-- | Whether the field @name@ of @rel@ can be a computed field that returns a set. A column of that name wins; without
-- an entry for the relation or a catalog the answer is yes, and so it is for every lookup that leaves it open.
--
-- Precision loss, on purpose: the lookup finding no function ('Absent') is no proof that there is none, since
-- PostgreSQL also calls a function whose first argument the row coerces to (a domain over the row type, a type of an
-- extension the catalog leaves out), and the planner is no resolver of those coercions. A name that is no column of the
-- relation may be a set whatever the lookup says. What it costs is a field that names nothing, which PostgreSQL
-- refuses, and an unresolved one a cast or the like lets through.
fieldMaySet :: Ctx -> QualifiedIdentifier -> Text -> Bool
fieldMaySet Ctx{cxTables, cxSupp, cxSearchPath} rel name = case HM.lookup rel cxTables of
  Nothing -> True
  Just table
    | isJust (HMI.lookup name (tableColumns table)) -> False
    | otherwise -> case cxSupp of
        Nothing -> True
        Just supp -> case findComputedField supp cxSearchPath rel name of
          Found SuppFunction{sfReturns = SuppReturn{srSetof}} -> srSetof
          _ -> True

-- | Whether an @!inner@ child, or a descendant a chain of consecutive @!inner@ joins reaches from it, removes rows: its
-- INNER JOIN carries the removal up to the embed that is left-joined above the chain.
innerRemovesRows :: Ctx -> ReadPlanTree -> Bool
innerRemovesRows ctx (Node rp kids)
  | RP.relJoinType rp == Just JTInner = removesRows ctx rp || any (innerRemovesRows ctx) kids
  | otherwise = False

-- | Whether an @!inner@ child, or a descendant a chain of consecutive @!inner@ joins reaches from it, reads a relation
-- the statement of a mutation of @mutated@ can hide (see 'embedHidden'): the INNER JOIN of that descendant finds no
-- row for what the statement writes, and carries the removal up to the embed that is left-joined above the chain.
innerHidden :: Ctx -> QualifiedIdentifier -> ReadPlanTree -> Bool
innerHidden ctx mutated node@(Node rp kids)
  | RP.relJoinType rp == Just JTInner = nodeHidden ctx mutated node || any (innerHidden ctx mutated) kids
  | otherwise = False

-- | One embed: how it is joined, whether its value can be null, what it merges or nests, and its own shape.
embedEntry :: Env -> Parent -> Maybe Hoist -> RelSelectField -> ReadPlanTree -> Emb
embedEntry env@Env{evCtx = ctx, evWrite} par hoist sel node@(Node rp kids) = Emb json outputs notes
  where
    rel = RP.from rp
    relationship = RP.relToParent rp
    isSpread = isJust (RP.relSpread rp)
    isToOneSpread = RP.relSpread rp == Just ToOneSpread
    toOne = maybe True relIsToOne relationship
    key = fromMaybe (RP.relName rp) (RP.relAlias rp)
    isEmpty = case sel of JsonEmbed{rsEmptyEmbed} -> rsEmptyEmbed; _ -> False
    -- A computed relationship calls the function directly, which checks only the types of the row it returns,
    -- not the constraints of the table: its columns, and the first-level to-one embeds of its rows, are read
    -- as the rows of a function (nullable, reason @function-rows@), as at the root of an RPC plan.
    computed = maybe False isComputed relationship
    embedCtx = if computed then ctx{cxRows = Just TableRows} else ctx
    -- A computed relationship to a function that returns ONE composite (not @setof@): Postgres always yields a
    -- row, a composite of NULLs when nothing matches, so the embed is never null.
    singleComposite = maybe False (computedReturnsSingleComposite ctx) relationship
    idPath = pIdPath par <> [key]
    outPath = if isSpread then pOutPath par else pOutPath par <> [key]
    joinInner = RP.relJoinType rp == Just JTInner

    -- Nullability of the embed's value (see v3 §5.2 and v5 §5.2). A to-many embed is an array, never null.
    -- In a mutation plan a view origin is a view below an embed (an embed off the written relation hangs from a table,
    -- or from a written view, which @embedHidden@ already makes @write@): its rows are read like a read does, from
    -- the physical tables under the snapshot of the statement, so a printer may trace it.
    (proof, proofNotes) = maybe (Left "unknown-relationship", []) (relProof ctx) relationship
    -- The embed's own rows can go away: a filter on it, an offset or limit 0. Nested @!inner@: a direct child
    -- joined with INNER JOIN drops the row of this embed when it has no match, and so does a child that a chain of
    -- consecutive @!inner@ joins leaves with no row: a filter, an offset or a limit of 0 on any @!inner@ descendant of the
    -- chain removes the rows that decide the join of this embed, so no declaration may call it present.
    filtered = removesRows ctx rp || any (innerRemovesRows ctx) kids
    nestedInner = any ((== Just JTInner) . RP.relJoinType . rootLabel) kids
    (ownNullable, ownReason)
      | not toOne = (False, "array")
      | joinInner = (False, "inner-join")
      | singleComposite, not filtered, not nestedInner = (False, "single-composite")
      -- the embed reads the written relation, or an @!inner@ descendant of its chain does: that join drops the row of
      -- this embed (a declaration cannot say what the statement hides, so @write@ is not claimable)
      | Just mutated <- evWrite, nodeHidden ctx mutated node || any (innerHidden ctx mutated) kids = (True, "write")
      -- a filter or a !inner child can drop the row whatever the function returns: a printer that restores the embed
      -- from the trace (only reason @function-rows@) must not see these
      | pFunctionRows par, filtered = (True, "filtered")
      | pFunctionRows par, nestedInner = (True, "nested-inner")
      | pFunctionRows par = (True, "function-rows")
      -- Whatever the key proves, the embed's own row can go away: a filter, an offset or a limit of 0 (no declaration
      -- may remove it) or a !inner child (only one that lists the child). They outrank every reason the key leaves, a
      -- withdrawn proof (@fk-not-validated@) or a view origin a printer traces (@view-origin-traceable@) included:
      -- the key says what the data decides, never what the query itself removes
      | filtered = (True, "filtered")
      | nestedInner = (True, "nested-inner")
      | Left r <- proof = (True, r)
      | otherwise = (False, "fk-proven")
    -- Inside a to-one spread that can be null, the values are merged into the parent: they inherit it.
    nullable = ownNullable || isJust (pInherited par)
    reason = if ownNullable then ownReason else maybe ownReason (const "spread-parent") (pInherited par)

    sub = case [s | Node si s <- pSelect par, matchesSelect si rp] of
      (s : _) -> s
      [] -> []
    (fields, fieldNotes)
      | isToOneSpread = spreadFields embedCtx sub rel hoist nullable rp
      | otherwise = nodeFields embedCtx sub rp rel
    children =
      childEmbeds
        env
        Parent
          { pIdPath = idPath
          , pOutPath = outPath
          , pInherited = if isToOneSpread && nullable then Just reason else Nothing
          , pSelect = sub
          , pFunctionRows = computed
          }
        (if isToOneSpread then hoist else Nothing)
        node

    outputs
      | isSpread = [pOutPath par <> [fName f] | f <- fields] <> concatMap emOutputs children
      | isEmpty = []
      | otherwise = [outPath]
    notes = fieldNotes <> proofNotes <> concatMap emNotes children

    json =
      object
        [ "name" .= RP.relName rp
        , "alias" .= RP.relAlias rp
        , "key" .= (if isSpread || isEmpty then Nothing else Just key)
        , "spread" .= isSpread
        , "empty" .= isEmpty
        , "path" .= idPath
        , "outputs" .= outputs
        , "join" .= (if joinInner then "inner" else "left" :: Text)
        , "cardinality" .= (if toOne then "one" else "many" :: Text)
        , "relationship" .= (relationshipJSON <$> relationship)
        , "target" .= targetJSON rel relationship
        , "nullable" .= nullable
        , "reason" .= reason
        , "fkProven" .= isRight proof
        , "shape"
            .= object
              [ "relation" .= qiJSON rel
              , "fields" .= (fieldJSON <$> fields)
              , "embeds" .= (emJSON <$> children)
              ]
        ]

isComputed :: Relationship -> Bool
isComputed = \case
  ComputedRelationship{} -> True
  _ -> False

-- | Whether a computed relationship is a function that returns a single composite value (not @setof@). The
-- relationship names the function and the table of its argument; the dump lists the overloads of a name, and the
-- one that takes the table as its only argument decides (upstream's computed relationships have @pronargs = 1@). Upstream leaves a function with an unnamed argument out of its routines but
-- keeps it as a computed relationship: the supplementary catalog tells what it returns, and without it (or
-- without an entry) the embed is not known to be a single composite.
computedReturnsSingleComposite :: Ctx -> Relationship -> Bool
computedReturnsSingleComposite Ctx{cxRoutines, cxSupp} = \case
  ComputedRelationship{relFunction, relTable} ->
    let takesTable r = case pdParams r of
          [p] -> sameTypeRef (ppType p) (typeSpelling relTable)
          _ -> False
        inCatalog = do
          supp <- cxSupp
          SuppFunction{sfReturns = SuppReturn{srKind, srSetof}} <- findFunction supp relFunction [typeSpelling relTable]
          Just (srKind == "composite" && not srSetof)
    in  case filter takesTable (HM.lookupDefault [] relFunction cxRoutines) of
          r : _ -> funcReturnsSingleComposite r
          [] -> fromMaybe False inCatalog
  _ -> False

-- | Whether a parsed select relation is the one a plan node came from.
matchesSelect :: SelectItem -> RP.ReadPlan -> Bool
matchesSelect si rp = case si of
  SelectRelation{selRelation, selAlias} -> selRelation == RP.relName rp && selAlias == RP.relAlias rp && isNothing (RP.relSpread rp)
  SpreadRelation{selRelation} -> selRelation == RP.relName rp && isJust (RP.relSpread rp)
  _ -> False

-- | The fields a to-one spread merges into its parent. Upstream strips the aggregates of a spread's select
-- (@hoistFromSelectFields@) and applies them in the @rsSpreadSel@ of the nearest non-spread ancestor, so each
-- select item is put back together with the aggregate found at its position there. The values are nullable
-- when the join can be (@widen@), except an aggregate that is never null (@count@).
spreadFields :: Ctx -> [Tree SelectItem] -> QualifiedIdentifier -> Maybe Hoist -> Bool -> RP.ReadPlan -> ([Field], [Text])
spreadFields ctx selectTree rel hoist widen rp = (concat fs, concat ns <> starNotes ctx selectTree rel)
  where
    (fs, ns) = unzip (zipWith one [0 ..] (RP.select rp))
    one :: Int -> CoercibleSelectField -> ([Field], [Text])
    one i cs = case hoisted i of
      Just (f, c) ->
        let (flds, notes) = resolveOne ctx rel cs{csAggFunction = Just f, csAggCast = c}
        in  (flds, notes) -- an aggregate says by itself whether it is null: no widening
      Nothing ->
        let (flds, notes) = resolveOne ctx rel cs
        in  (widenField widen <$> flds, notes)
    hoisted i = do
      Hoist{hSels, hOff} <- hoist
      SpreadSelectField{ssSelAggFunction = Just f, ssSelAggCast = c} <- listToMaybe (drop (hOff + i) hSels)
      Just (f, c)

widenField :: Bool -> Field -> Field
widenField widen f = f{fNullable = fNullable f || widen}

-- | The relationship of an embed and, for a to-one one, whether its row is proven to exist: only a many-to-one
-- (or the owning side of a one-to-one) whose key columns are all NOT NULL, whose key is validated, between two
-- tables. The @Left@ says what is missing. A key whose validity the catalog does not give counts as not proven
-- and is noted, so a missing catalog never silently widens or narrows a type.
--
-- A table with children by ordinary inheritance (@inherited-source@) proves nothing either: a foreign key is not
-- inherited, so a row of a child that a scan of the table returns can reference a row that does not exist.
--
-- A view origin is never proven here: the catalog has no @attnotnull@ for the columns of a view. The key of a plain
-- view (the catalog says its @kind@ is @v@) to a table is @view-origin-traceable@: a printer that traces the view
-- down to its base table can prove it. Any other view origin, and a view target, is @view-origin@.
relProof :: Ctx -> Relationship -> (Either Text (), [Text])
relProof Ctx{cxTables, cxSupp} = \case
  ComputedRelationship{} -> (Left "computed", [])
  Relationship{relCardinality = card, relTable, relTableIsView, relFTableIsView} -> case card of
    M2O{relCons, relColumns} -> ownKey relTable relTableIsView relFTableIsView relCons relColumns
    O2O{relCons, relColumns, isParent = False} -> ownKey relTable relTableIsView relFTableIsView relCons relColumns
    O2O{} -> (Left "inverse-o2o", [])
    _ -> (Left "to-many", [])
  where
    ownKey origin originIsView targetIsView cons cols
      | originIsView = (Left (if plainView origin && not targetIsView then "view-origin-traceable" else "view-origin"), [])
      | targetIsView = (Left "view-target", [])
      | not (all (notNull origin . fst) cols) = (Left "nullable-fk-column", [])
      | inheritedSource origin = (Left "inherited-source", [])
      | otherwise = case cxSupp >>= \supp -> foreignKeyValidated supp origin cons of
          Just True -> (Right (), [])
          Just False -> (Left "fk-not-validated", [])
          Nothing -> (Left "fk-unknown", ["fk-validation:" <> qualified origin <> "." <> cons])
    plainView origin = maybe False (`isPlainView` origin) cxSupp
    inheritedSource origin = maybe False (`isInheritanceParent` origin) cxSupp
    notNull origin col = case HM.lookup origin cxTables >>= HMI.lookup col . tableColumns of
      Just c -> not (colNullable c)
      Nothing -> False

relationshipJSON :: Relationship -> Value
relationshipJSON = \case
  ComputedRelationship{relFunction} -> mk "computed" Nothing Nothing [] Nothing (Just relFunction)
  Relationship{relCardinality = card} -> case card of
    M2O{relCons, relColumns} -> mk "m2o" (Just "origin") (Just relCons) relColumns Nothing Nothing
    O2O{relCons, relColumns, isParent} -> mk "o2o" (Just (if isParent then "target" else "origin")) (Just relCons) relColumns Nothing Nothing
    O2M{relCons, relColumns} -> mk "o2m" (Just "target") (Just relCons) relColumns Nothing Nothing
    M2M Junction{junTable, junConstraint1, junConstraint2} ->
      mk "m2m" Nothing Nothing [] (Just (junTable, [junConstraint1, junConstraint2])) Nothing
  where
    mk :: Text -> Maybe Text -> Maybe Text -> [(Text, Text)] -> Maybe (QualifiedIdentifier, [Text]) -> Maybe QualifiedIdentifier -> Value
    mk kind fkSide constraint cols junction function =
      object
        [ "kind" .= kind
        , "fkSide" .= fkSide
        , "constraint" .= constraint
        , "columns" .= [object ["from" .= from, "to" .= to] | (from, to) <- cols]
        , "junction" .= ((\(qi, cs) -> object ["schema" .= qiSchema qi, "name" .= qiName qi, "constraints" .= cs]) <$> junction)
        , "function" .= (qiJSON <$> function)
        ]

-- | The relation the embed reads: the table or view it resolves its fields against, or, for a computed
-- relationship, the function that produces it.
targetJSON :: QualifiedIdentifier -> Maybe Relationship -> Value
targetJSON (QualifiedIdentifier s n) relationship =
  object ["schema" .= s, "name" .= n, "kind" .= kind]
  where
    kind :: Text
    kind = case relationship of
      Just ComputedRelationship{} -> "function"
      Just Relationship{relFTableIsView = True} -> "view"
      _ -> "table"

resolveSelect :: Ctx -> QualifiedIdentifier -> [CoercibleSelectField] -> ([Field], [Text])
resolveSelect ctx rel sels = (concat fs, concat ns)
  where
    (fs, ns) = unzip (map (resolveOne ctx rel) sels)

resolveOne :: Ctx -> QualifiedIdentifier -> CoercibleSelectField -> ([Field], [Text])
resolveOne ctx rel csf@CoercibleSelectField{csField = cf, csAggFunction = agg, csAggCast = aggCast, csCast = cast}
  | isStar && isNothing agg && not (cfFullRow cf) = expandStar ctx rel
  | otherwise = ([mkField name final], notes)
  where
    isStar = cfName cf == "*" && null (cfJsonPath cf)
    name = selectOutputName csf

    (start, startNotes)
      | isStar = (Expr Nothing Nothing False Null False, []) -- count(*): nothing is read
      | isNothing agg, legacyCount ctx rel cf =
          -- @users.count@ is the call @count(users)@ over the whole row, as the spread count below: an aggregate of the
          -- path that takes the row of the relation can win over the builtin
          if rowAggregateOverloaded
            then (unresolvedExpr "a function named count of the search path may be called instead of the builtin aggregate", ["aggregate:count"])
            else (applyAggregate Count (Expr Nothing Nothing False Null False), [])
      | otherwise = baseExpr ctx rel cf

    notes =
      startNotes
        <> ["aggregate:" <> aggName fn | Just fn <- [agg], overloaded fn]
        <> ["cast-type:" <> c | Just c <- [cast, aggCast'], not (isCastFound (resolveCastType ctx c))]

    -- Upstream emits the aggregate unqualified (@COUNT(v)@), so a function or aggregate of the path that shares its
    -- name and takes the operand can win over the builtin. @count(*)@ reads no argument; the count of a spread
    -- (@...parent(count())@) is over the whole row of the parent, which is the operand.
    overloaded fn =
      (not isStar || cfFullRow cf)
        && maybe False (\supp -> aggregateOverloaded supp (cxSearchPath ctx) (aggName fn) operand) (cxSupp ctx)
    operand
      | cfFullRow cf = Just [typeSpelling rel]
      | otherwise = (\t -> t : maybeToList (eBase inner)) <$> eType inner
    rowAggregateOverloaded = maybe False (\supp -> aggregateOverloaded supp (cxSearchPath ctx) "count" (Just [typeSpelling rel])) (cxSupp ctx)
    aggregate fn e
      | overloaded fn = unresolvedExpr ("a function named " <> aggName fn <> " of the search path may be called instead of the builtin aggregate")
      | otherwise = applyAggregate fn e

    -- Upstream's @pgFmtApplyAggregate Nothing _@ drops the second cast: it only applies after an aggregate.
    aggCast' = if isJust agg then aggCast else Nothing

    -- what the aggregate is applied to
    inner =
      applyCast ctx cast
        . maybe id applyRepresentation (cfTransform cf)
        . applyJsonPath (cfToJson cf) (cfJsonPath cf)
        $ start
    -- A reference PostgreSQL rejects as ambiguous stays the refusal whatever is applied to it: the request fails, so
    -- no cast, JSON path, representation or aggregate gives it a type.
    final
      | ambiguousAttr ctx (cfName cf) = start
      | otherwise = applyCast ctx aggCast' (maybe inner (`aggregate` inner) agg)

-- | The name a select item has in the response, as PostgreSQL labels it: the alias, else the aggregate's name
-- (@sum@, @count@), else the field name (upstream @addAliases@ has already put the last JSON key in the alias).
selectOutputName :: CoercibleSelectField -> Text
selectOutputName CoercibleSelectField{csField, csAggFunction, csAlias} =
  fromMaybe (maybe (cfName csField) aggName csAggFunction) csAlias

aggName :: AggregateFunction -> Text
aggName = T.toLower . T.pack . show

-- | Whether the column order of a relation is known (or there is nothing to order).
columnOrderKnown :: Ctx -> QualifiedIdentifier -> Bool
columnOrderKnown Ctx{cxTables, cxSupp} rel = case HM.lookup rel cxTables of
  Nothing -> True
  Just table -> snd (orderColumns cxSupp rel (HMI.keys (tableColumns table)))

-- | An unexpanded @*@ (upstream only expands it next to aggregates or data representations): every
-- physical column in @attnum@ order. Computed fields are not columns, so they are not part of it. The
-- rows of a function have the columns of what it returns.
expandStar :: Ctx -> QualifiedIdentifier -> ([Field], [Text])
expandStar ctx@Ctx{cxTables, cxSupp, cxRows} rel = case cxRows of
  Just (AttrRows attrs) -> ([mkField n e | (n, e) <- attrs], [])
  Just (NoRows reason) -> ([mkField "*" (unresolvedExpr reason)], [])
  _ -> case HM.lookup rel cxTables of
    Nothing -> ([mkField "*" (unresolvedExpr ("unknown relation " <> qualified rel))], [])
    Just table ->
      let dumpOrder = HMI.keys (tableColumns table)
          (ordered, known) = orderColumns cxSupp rel dumpOrder
          columns = [col | n <- ordered, Just col <- [HMI.lookup n (tableColumns table)]]
      in  (columnField ctx rel <$> columns, ["column-order:" <> qualified rel | not known])

columnField :: Ctx -> QualifiedIdentifier -> Column -> Field
columnField ctx rel col = mkField (colName col) (columnExpr ctx rel col)

-- | A column. Read from the rows of a function it is nullable, whatever the table says: the function may
-- return rows the table constraints would refuse.
columnExpr :: Ctx -> QualifiedIdentifier -> Column -> Expr
columnExpr Ctx{cxRows} rel col = case cxRows of
  Just TableRows -> e{eNullable = True, eRows = True}
  _ -> e
  where
    ty = normalizeType (colNominalType col)
    base = let b = normalizeType (colType col) in if b == ty then Nothing else Just b
    -- The provenance says the column is read from function rows, so a JSON path, a cast or an aggregate over it
    -- still tells where the value comes from: its table's constraints do not hold for it.
    prov = object (["kind" .= str "plain", "source" .= object ["schema" .= qiSchema rel, "relation" .= qiName rel, "column" .= colName col]] <> ["functionRows" .= True | fromRows])
    fromRows = case cxRows of
      Just TableRows -> True
      _ -> False
    e = Expr (Just ty) base (colNullable col) prov False

-- | A bare @count@ that names no column and no computed field of a table. Upstream parses it as an ordinary
-- field; Postgres reads @<table>.count@ as the function @count(<table>)@ (attribute notation on a row), which
-- is the @count@ aggregate over the rows, so it is @count()@: @int8@, never null. No other aggregate has this
-- spelling (@sum@ and the like are not functions of a row), and a column or computed field of that name wins.
-- It needs the supplementary catalog to rule a computed field out. An aggregate of the path that takes the row of the
-- relation can win over the builtin: 'resolveOne' checks that before it grants the type.
legacyCount :: Ctx -> QualifiedIdentifier -> CoercibleField -> Bool
legacyCount Ctx{cxTables, cxSupp, cxRows, cxSearchPath} rel CoercibleField{cfName, cfJsonPath} =
  cfName == "count" && null cfJsonPath && rowsAreTable && case (HM.lookup rel cxTables, cxSupp) of
    (Just table, Just supp) -> isNothing (HMI.lookup cfName (tableColumns table)) && absent (findComputedField supp cxSearchPath rel cfName)
    _ -> False
  where
    absent = \case
      Absent -> True
      _ -> False
    rowsAreTable = case cxRows of
      Nothing -> True
      Just TableRows -> True
      _ -> False

-- | A named field of the relation: a column, or a computed field (a function over the row type). The root
-- of an RPC plan reads its columns from the rows of the function.
baseExpr :: Ctx -> QualifiedIdentifier -> CoercibleField -> (Expr, [Text])
baseExpr ctx@Ctx{cxTables, cxSupp, cxRows, cxSearchPath, cxTypes} rel CoercibleField{cfName = name} = case cxRows of
  Just (AttrRows attrs) -> case [e | (n, e) <- attrs, n == name] of
    [e] -> (e, [])
    [] -> bad ("no attribute " <> name <> " in the rows of the function") []
    -- several @OUT@ columns share the name (see 'ambiguousAttr')
    _ -> bad ("several attributes of the rows of the function are named " <> name <> ": the reference is ambiguous") []
  Just (NoRows reason) -> bad reason []
  _ -> case HM.lookup rel cxTables of
    Nothing -> bad ("unknown relation " <> qualified rel) []
    Just table -> case HMI.lookup name (tableColumns table) of
      Just col -> (columnExpr ctx rel col, [])
      Nothing -> case cxSupp of
        Nothing -> bad (noField <> " (no supplementary catalog: computed fields are unknown)") ["computed-field:" <> qualified rel <> "." <> name]
        Just supp -> case findComputedField supp cxSearchPath rel name of
          Absent -> bad noField []
          Uncovered ->
            bad
              (noField <> " (the catalog does not cover every schema of the search path: a computed field may be there)")
              ["computed-field:" <> qualified rel <> "." <> name]
          Ambiguous ->
            bad
              (noField <> " (several functions of that name take the row type, with defaults for their other arguments: PostgreSQL cannot choose)")
              ["computed-field:" <> qualified rel <> "." <> name]
          MaybeVariadic ->
            bad
              (noField <> " (a function of the search path takes an array of the row type, which is a candidate when its argument is VARIADIC)")
              ["computed-field:" <> qualified rel <> "." <> name]
          Found SuppFunction{sfSchema, sfName, sfReturns = SuppReturn{srSetof, srType}}
            | srSetof -> bad ("function " <> sfSchema <> "." <> sfName <> " returns a set") []
            | otherwise ->
                ( Expr
                    (Just (normalizeType srType))
                    (domainBase cxTypes (normalizeType srType)) -- the base type of a domain the catalog knows
                    True
                    ( object
                        [ "kind" .= str "computed"
                        , "function" .= object ["schema" .= sfSchema, "name" .= sfName]
                        , "relation" .= qiJSON rel
                        ]
                    )
                    False
                , []
                )
  where
    noField = "no column or computed field " <> name <> " on " <> qualified rel
    bad reason notes = (unresolvedExpr reason, notes)

-- | Whether several @OUT@ columns of the rows of the function share the name (@OUT integer, OUT column1 text@):
-- PostgreSQL rejects a reference to it as ambiguous (@parse_relation.c@, @scanRTEForColumn@), a star still lists them
-- all.
ambiguousAttr :: Ctx -> Text -> Bool
ambiguousAttr Ctx{cxRows = Just (AttrRows attrs)} name = length [() | (n, _) <- attrs, n == name] > 1
ambiguousAttr _ _ = False

unresolvedExpr :: Text -> Expr
unresolvedExpr reason = Expr Nothing Nothing True (unresolved reason) False

unresolved :: Text -> Value
unresolved reason = object ["kind" .= str "unresolved", "reason" .= reason]

-- | Whether a value is a computed field that returns a set (see 'baseExpr'). Its empty set removes the row of the
-- query, so no cast, JSON path, representation or aggregate may give it a type: it stays unresolved, the way the bare
-- field is, and the select item that holds it is refused whatever wraps it.
returnsSet :: Expr -> Bool
returnsSet e = case eProv e of
  Object o | Just (String "unresolved") <- KM.lookup "kind" o, Just (String reason) <- KM.lookup "reason" o -> " returns a set" `T.isSuffixOf` reason
  _ -> False

-- | @->@ keeps json/jsonb, @->>@ is text. Upstream reads a column of any other type, and every field it
-- cannot find in a table (the attributes of a standalone composite, @OUT@ columns, computed fields), as
-- @to_jsonb(col)->...@ (@cfToJson@, @resolveTypeOrUnknown@ in @Plan.hs@), which is @jsonb@. A JSON path is
-- nullable whatever it reads: the key or index may be absent.
applyJsonPath :: Bool -> [JsonOperation] -> Expr -> Expr
applyJsonPath _ [] e = e
applyJsonPath _ _ e | returnsSet e = e
applyJsonPath toJson path e =
  Expr
    (Just resultType)
    Nothing
    True
    (object ["kind" .= str "jsonPath", "of" .= eProv e, "path" .= jsonPathSteps path])
    False
  where
    resultType = case reverse path of
      J2Arrow{} : _ -> "text"
      _ | not toJson, eType e == Just "json" -> "json"
      _ -> "jsonb"

-- | A JSON path as the plan writes it: each step with its operator and key or index.
jsonPathSteps :: [JsonOperation] -> [Value]
jsonPathSteps = map step
  where
    step = \case
      JArrow o -> operand "->" o
      J2Arrow o -> operand "->>" o
    operand op = \case
      JKey k -> object ["op" .= (op :: Text), "key" .= k]
      -- The parser keeps the sign of an index (@->+1@).
      JIdx i -> object ["op" .= op, "index" .= maybe (String i) (Number . fromIntegral) (readMaybe (T.unpack (fromMaybe i (T.stripPrefix "+" i))) :: Maybe Int)]

-- | A data representation maps the column to the output format (json). Upstream does not say what the
-- mapping function returns, so the value is nullable json. (Untested: the fixture has no representations.)
applyRepresentation :: Text -> Expr -> Expr
applyRepresentation _ e | returnsSet e = e
applyRepresentation fn e =
  Expr (Just "json") Nothing True (object ["kind" .= str "representation", "of" .= eProv e, "function" .= fn]) False

applyCast :: Ctx -> Maybe Text -> Expr -> Expr
applyCast _ Nothing e = e
applyCast _ _ e | returnsSet e = e
applyCast ctx (Just c) e = case resolveCastType ctx c of
  CastUnknown -> unresolvedExpr ("no type named " <> c <> " is known to the catalog")
  CastUncovered -> unresolvedExpr ("the catalog does not cover every schema of the search path, so the type named " <> c <> " cannot be told")
  CastUnresolved -> unresolvedExpr ("the type named " <> c <> " exists, but the catalog does not tell what it is")
  CastFound ty base ->
    Expr (Just ty) base (eNullable e || not (maybe False (\from -> castKeepsNonNull ctx from ty) (eType e))) (object ["kind" .= str "cast", "of" .= eProv e, "to" .= ty]) (eRows e)

-- | Whether casting a non-NULL value from the first type to the second (both 'normalizeType'd) gives a non-NULL
-- value. Only the pairs checked against the PostgreSQL sources are listed; every other cast is nullable.
--
-- Between builtin types the cast functions of @pg_cast@ never return NULL except @timestamp_time@,
-- @timestamptz_time@ and @timestamptz_timetz@ (@date.c@: NULL for infinity), so the allowlist is:
--
-- * a type to itself;
-- * among @int2@, @int4@, @int8@, @numeric@, @float4@ and @float8@: out-of-range values raise an error;
-- * any type to @text@, @varchar@ or @bpchar@: the output function of a non-NULL value is never NULL;
-- * among @text@, @varchar@, @bpchar@ and @name@.
--
-- A user type on either side keeps non-NULL only for a type to itself, or to @text@, @varchar@ or @bpchar@
-- when the catalog lists its @pg_cast@ rows and none is a cast /function/ for that pair: PostgreSQL prefers a
-- @pg_cast@ function over the I/O conversion (@find_coercion_pathway@), and a user function may return NULL.
-- A domain is cast like its base type. Without that list a user type is nullable.
castKeepsNonNull :: Ctx -> Text -> Text -> Bool
castKeepsNonNull Ctx{cxTypes, cxSupp} from to
  | builtin from && builtin to = builtinKeeps
  | from == to = True
  | to `elem` textual = case cxSupp >>= suppCasts of
      Nothing -> False
      Just casts -> maybe False (all (\src -> (src, to, "f") `notElem` casts)) (sources from)
  | otherwise = False
  where
    builtin = isBuiltinType
    builtinKeeps =
      from == to
        || (from `elem` numbers && to `elem` numbers)
        || to `elem` textual
        || (from `elem` named && to `elem` named)
    numbers = ["int2", "int4", "int8", "numeric", "float4", "float8"]
    textual = ["text", "varchar", "bpchar"]
    named = "name" : textual
    -- The type and, for a domain, its base: those whose casts apply. 'Nothing' for a name the catalog and the dump
    -- do not know: it may be a domain over a type with a cast.
    sources t
      | Just element <- T.stripSuffix "[]" t = map (<> "[]") <$> sources element
      | isBuiltinType t = Just [t]
      | otherwise = case typeInfo cxTypes t of
          Just (DomainOver base) -> Just [t, base]
          Just PlainType -> Just [t]
          _ -> Nothing

-- | What a cast name stands for.
data CastType
  = CastFound Text (Maybe Text)
  -- ^ A type, with its base type when it is a domain the catalog knows.
  | CastUnknown
  -- ^ No type of that name on the search path (every schema of which the catalog covers).
  | CastUncovered
  -- ^ A schema of the search path the catalog does not cover comes before any type of that name.
  | CastUnresolved
  -- ^ The first type of that name on the search path is one the catalog cannot tell what it is.

isCastFound :: CastType -> Bool
isCastFound = \case
  CastFound{} -> True
  _ -> False

-- | The type a cast names. Upstream pastes the name into the SQL as it was written (@CAST(x AS name)@): the
-- parser only lets letters, digits, @_@, @$@ and spaces through, so there is no quoting, no schema and no
-- @[]@, and Postgres folds the name to lower case. The SQL spellings of the grammar (@int@, @double
-- precision@, @character varying@, ...) always mean the @pg_catalog@ type. Any other name is looked up like
-- Postgres does through the search path of the request (its schema, then @db-extra-search-path@), with
-- @pg_catalog@ in front unless the path lists it (@namespace.c@, @recomputeNamespacePath@): a user type of a
-- schema before an explicit @pg_catalog@ hides the builtin of that name. A schema the catalog does not cover
-- may hold a type of the name, so the answer is then open rather than the type of a later schema. @_name@ is
-- the array of the type @name@.
resolveCastType :: Ctx -> Text -> CastType
resolveCastType Ctx{cxTypes, cxSupp, cxSearchPath} raw = go (T.toLower (T.unwords (T.words raw)))
  where
    path = if "pg_catalog" `elem` cxSearchPath then cxSearchPath else "pg_catalog" : cxSearchPath
    covered s = s == "pg_catalog" || maybe False (`covers` s) cxSupp
    go name
      | isSqlTypeAlias name = CastFound (normalizeType name) Nothing
      | otherwise = walk path
      where
        builtin = normalizeType name
        -- the array of a builtin has the @pg_type@ name of its element behind an underscore (@_int4@, @_text@): the
        -- element is named as @pg_catalog@ names it, so @_integer@ is not the array of @int4@, and it is a type that
        -- has an array type, so @_void@ is not the array of @void@
        builtinElement = T.stripPrefix "_" name >>= \e -> if hasBuiltinArray e then Just e else Nothing
        walk [] = CastUnknown
        walk (s : rest)
          | s == "pg_catalog" = case builtinElement of
              _ | isBuiltinType builtin -> CastFound builtin Nothing
              Just element -> CastFound (element <> "[]") Nothing
              Nothing -> walk rest
          -- An array type is a type of its own, named by @pg_type@ (@_name@ unless that was taken): it is found
          -- at the schema that has it, like any other name, and a domain named @_d@ in a later schema does not win.
          | Just element <- cxSupp >>= HM.lookup (QualifiedIdentifier s name) . suppArrays = CastFound (element <> "[]") Nothing
          | Just info <- HM.lookup (QualifiedIdentifier s name) cxTypes = case info of
              PlainType -> CastFound (typeSpelling (QualifiedIdentifier s name)) Nothing
              DomainOver base -> CastFound (typeSpelling (QualifiedIdentifier s name)) (Just base)
              OpenType -> CastUnresolved
          | covered s = walk rest
          | otherwise = CastUncovered

-- | What 'knownTypes' says of a type name.
data TypeInfo
  = PlainType
  -- ^ A type that is no domain.
  | DomainOver Text
  -- ^ A domain, with the last base of its chain.
  | OpenType
  -- ^ The name exists, but what it is cannot be told: the catalog does not describe it, or the chain of the domain
  -- cannot be followed to its end. It still takes the name from a later schema of the search path.

-- | The user types known by @schema.name@ (element type of arrays), with what each is. The supplementary catalog
-- enumerates every type of the schemas it covers; the schema dump adds what it mentions (columns, tables and
-- routines), and the catalog adds the composite types and the types of its functions. A domain over a domain has the
-- base of the last one.
knownTypes :: SchemaCache -> Maybe Supplementary -> HM.HashMap QualifiedIdentifier TypeInfo
knownTypes sc supp = HM.mapWithKey resolve known
  where
    known = HM.fromListWith (\new old -> old <|> new) entries
    -- What the catalog says of a type: for a domain over a type outside @pg_catalog@ the dump reports the domain's own
    -- name as its type, so a column of one reads as no domain without it.
    link qi = supp >>= (`chainLink` qi)
    -- A name the dump mentions without a base is no certain non-domain: only a table or a composite is, and a type the
    -- catalog confirms. Any other is open, whether the catalog does not describe it or describes a chain that cannot
    -- be followed to its end (it never ends, or it reaches a type the catalog does not describe: a domain of a schema it
    -- does not cover, which it would list were it reachable from an exposed relation or function). An open type has
    -- no known base, so no cast of it keeps a value non-NULL, and it still hides the types of that name in later
    -- schemas.
    resolve qi base
      | qi `HS.member` plain = PlainType
      | Just b <- base = chased b
      | otherwise = case link qi of
          Nothing -> OpenType
          Just Nothing -> PlainType
          Just (Just b) -> chased b
    chased b = maybe OpenType (DomainOver . last . (b :)) (domainBases link b)
    plain =
      HS.fromList $
        HM.keys (dbTables sc)
          <> [qi | Just s <- [supp], qi <- HM.keys (suppComposites s) <> HM.keys (suppRelations s)]
    -- A type is known by the (schema, name) its spelling stands for, however the spelling quotes it. A
    -- spelling without a schema is a @pg_catalog@ type or not one this can place.
    ofSpelling t = [(qi, Nothing) | Just qi <- [parseTypeName (element t)]]
    entries =
      concat
        [ [(qi, base) | Just s <- [supp], (qi, base) <- HM.toList (suppTypes s)]
        , [ (qi, base)
          | t <- HM.elems (dbTables sc), col <- HMI.elems (tableColumns t)
          , let (nominal, base) = peel (normalizeType (colNominalType col)) (normalizeType (colType col))
          , Just qi <- [parseTypeName nominal]
          ]
        , [(qi, Nothing) | qi <- HS.toList plain]
        , concat [ofSpelling t | rs <- HM.elems (dbRoutines sc), r <- rs, t <- routineTypes r]
        , concat [ofSpelling (normalizeType t) | Just s <- [supp], attrs <- HM.elems (suppComposites s), (_, t) <- attrs]
        , concat [ofSpelling (normalizeType t) | Just s <- [supp], f <- suppFunctions s, t <- sfArgTypes f <> [srType (sfReturns f)] <> maybe [] (map snd) (sfOutColumns f)]
        ]
    element t = maybe t element (T.stripSuffix "[]" t)
    -- Arrays of a domain have the array of its base as base type.
    peel nominal base = case T.stripSuffix "[]" nominal of
      Just n -> peel n (fromMaybe base (T.stripSuffix "[]" base))
      Nothing -> (nominal, if base == nominal then Nothing else Just base)
    routineTypes r =
      (normalizeType . ppType <$> pdParams r)
        <> case pdReturnType r of
          Single t -> pgTypeName t
          SetOf t -> pgTypeName t
    -- The dump names a return type as @pg_type@ does, so an array is the type @_name@: whether it is an array is
    -- the catalog's to say (it holds the array types by their own name), not the underscore's: an enum can be
    -- named @_mood@. Without the catalog a name starting with an underscore is not known to be either.
    pgTypeName = \case
      Composite qi _ -> [typeSpelling qi]
      Scalar qi@(QualifiedIdentifier schema name)
        | schema == "pg_catalog" || T.null schema -> []
        | Just element <- supp >>= HM.lookup qi . suppArrays -> [element <> "[]"]
        | Just _ <- supp >>= HM.lookup qi . suppTypes -> [typeSpelling qi]
        | "_" `T.isPrefixOf` name -> []
        | otherwise -> [typeSpelling qi]

-- | What 'knownTypes' holds for a type spelling: 'Nothing' for a type it does not know.
typeInfo :: HM.HashMap QualifiedIdentifier TypeInfo -> Text -> Maybe TypeInfo
typeInfo types spelling = parseTypeName spelling >>= (`HM.lookup` types)

-- | The base type of a domain 'knownTypes' resolves.
domainBase :: HM.HashMap QualifiedIdentifier TypeInfo -> Text -> Maybe Text
domainBase types spelling = case typeInfo types spelling of
  Just (DomainOver base) -> Just base
  _ -> Nothing

-- | @count@ is @int8@ and never null; every other aggregate is null over an empty group. An input type the
-- aggregate does not exist for (@min@ of a @uuid@) is unresolved: Postgres refuses the request.
applyAggregate :: AggregateFunction -> Expr -> Expr
applyAggregate _ e | returnsSet e = e
applyAggregate fn e = case fn of
  Count -> Expr (Just "int8") Nothing False prov False
  _ -> case eBase e <|> eType e of -- a domain aggregates as its base type
    Nothing -> Expr Nothing Nothing True prov False
    Just input -> case aggregateType fn input of
      Just ty -> Expr (Just ty) Nothing True prov False
      Nothing -> Expr Nothing Nothing True (unresolved ("no " <> aggName fn <> " aggregate for type " <> input)) False
  where
    prov = object ["kind" .= str "aggregate", "function" .= aggName fn, "of" .= eProv e]

-- | Where the rows of a function come from.
data RpcRows = RpcRows
  { rrRel :: Maybe QualifiedIdentifier
  -- ^ The relation of the shape; 'Nothing' for a scalar return (no rows, no shape). @pg_catalog.record@ for
  -- @RETURNS TABLE@ / @OUT@ columns.
  , rrRows :: Rows
  , rrSource :: Value
  , rrNotes :: [Text]
  }

-- | The rows of a function, from its return type (the dump) and, for a composite type or @RETURNS TABLE@, the
-- supplementary catalog.
rpcRows :: Ctx -> Routine -> RpcRows
rpcRows Ctx{cxTables, cxSupp, cxTypes} proc = case pdReturnType proc of
  Single (Scalar _) -> scalar
  SetOf (Scalar _) -> scalar
  Single (Composite qi _) -> composite qi
  SetOf (Composite qi _) -> composite qi
  where
    fn = QualifiedIdentifier (pdSchema proc) (pdName proc)
    scalar = RpcRows Nothing (NoRows "the function returns a scalar") Null []
    unknown qi = RpcRows (Just qi) (NoRows ("the columns of " <> qualified qi <> " are unknown")) Null ["rpc-columns:" <> qualified fn]
    -- A function with @OUT@, @INOUT@ or @TABLE@ columns is a composite for upstream whatever it returns: @record@
    -- for several columns, the type of the column for one (@f(INOUT n int)@ is @Single (Composite pg_catalog.int4)@
    -- and answers @{"n": 3}@). The rows have the columns the catalog lists, under the relation @pg_catalog.record@.
    -- That is the case of a @record@ or scalar return only: a function that returns a named row type has the
    -- columns of the row type (@f(OUT u users)@ answers the row of @users@, expanded), as it has for upstream.
    composite qi
      | Just cols <- outColumns qi =
          RpcRows
            (Just (QualifiedIdentifier "pg_catalog" "record"))
            (AttrRows [(n, attribute (object ["kind" .= str "outColumn", "function" .= qiJSON fn, "column" .= n]) t) | (n, t) <- cols])
            (object ["kind" .= str "returnsTable", "columns" .= [object ["name" .= n, "pgType" .= normalizeType t] | (n, t) <- cols]])
            []
      | isRecord qi = unknown qi
      | Just table <- HM.lookup qi cxTables =
          RpcRows (Just qi) TableRows (object ["kind" .= str "relation", "schema" .= qiSchema qi, "name" .= qiName qi, "view" .= tableIsView table]) []
      | Just attrs <- cxSupp >>= HM.lookup qi . suppComposites =
          RpcRows
            (Just qi)
            (AttrRows [(n, attribute (object ["kind" .= str "compositeAttribute", "type" .= qiJSON qi, "attribute" .= n]) t) | (n, t) <- attrs])
            (object ["kind" .= str "composite", "schema" .= qiSchema qi, "name" .= qiName qi])
            []
      | otherwise = unknown qi
    outColumns qi = do
      f <- cxSupp >>= (`findRoutine` proc)
      cols <- sfOutColumns f
      guard (isRecord qi || srKind (sfReturns f) == "scalar")
      Just cols
    -- Neither an @OUT@ column nor an attribute carries a constraint, and a function can return anything.
    attribute prov t = let ty = normalizeType t in Expr (Just ty) (domainBase cxTypes ty) True prov True

-- | @provolatile@ of the function. The dump carries it (it is what upstream picks the transaction mode from).
routineVolatility :: Routine -> Text
routineVolatility proc = case pdVolatility proc of
  Immutable -> "immutable"
  Stable -> "stable"
  Volatile -> "volatile"

-- | The target of every filter of a plan, in the order upstream applies them: for each node of the tree
-- (the root first), its @where_@, which holds the filters and the @or@ / @and@ trees of the query that name
-- the node. @rootWhere@ is the filter of a mutation, which upstream keeps in the mutate plan.
--
-- A filter on a column reports the column (its type, nullability and provenance, as a select item would) and
-- its JSON path. A filter that names an embed (@embed=is.null@, @embed=not.is.null@) reports the embed it
-- tests. A filter that names neither a column nor a selected embed has an unresolved provenance; a filter
-- under an embed that is not selected makes upstream fail the plan (PGRST108), so it never gets here.
filtersOf :: Ctx -> Ctx -> QualifiedIdentifier -> [CoercibleLogicTree] -> ReadPlanTree -> ([Value], [Text])
filtersOf rootCtx ctx rootRel rootWhere tree = (concat vs, concat ns)
  where
    (vs, ns) = unzip (map (treeEntries rootCtx rootRel [] [] []) rootWhere <> walk rootCtx rootRel [] tree)

    walk c rel path (Node rp kids) =
      map (treeEntries c rel path kids []) (RP.where_ rp)
        <> concat [walk (kidCtx k) (RP.from k) (path <> [nodeKey k]) n | n@(Node k _) <- kids]

    -- The columns of a computed relationship are read from the rows of a function.
    kidCtx k
      | maybe False isComputed (RP.relToParent k) = ctx{cxRows = Just TableRows}
      | otherwise = ctx

    nodeKey rp = fromMaybe (RP.relName rp) (RP.relAlias rp)

-- | The filters of a logic tree. @groups@ are the enclosing @and@ / @or@ groups, outermost first.
treeEntries :: Ctx -> QualifiedIdentifier -> [Text] -> [ReadPlanTree] -> [(LogicOperator, Bool)] -> CoercibleLogicTree -> ([Value], [Text])
treeEntries ctx rel embed kids groups = \case
  CoercibleExpr negated op trees ->
    let (vs, ns) = unzip (map (treeEntries ctx rel embed kids (groups <> [(op, negated)])) trees)
    in  (concat vs, concat ns)
  CoercibleStmnt (CoercibleFilterNullEmbed negated aggAlias) ->
    let key = case find ((== aggAlias) . RP.relAggAlias . rootLabel) kids of
          Just (Node rp _) -> fromMaybe (RP.relName rp) (RP.relAlias rp)
          Nothing -> aggAlias
    in  ( [ object
              [ "kind" .= str "embed"
              , "embed" .= embed
              , "column" .= key
              , "tested" .= (embed <> [key])
              , "negated" .= negated
              , "logic" .= logic
              ]
          ]
        , []
        )
  CoercibleStmnt (CoercibleFilter{field = cf}) ->
    let (e, notes) = baseExpr ctx rel cf
    in  ( [ object $
              [ "kind" .= str "column"
              , "embed" .= embed
              , "column" .= cfName cf
              , "jsonPath" .= jsonPathSteps (cfJsonPath cf)
              , "logic" .= logic
              ]
                <> valuePairs (mkField (cfName cf) e)
          ]
        , notes
        )
  where
    logic = [object ["operator" .= (case op of And -> "and"; Or -> "or" :: Text), "negated" .= negated] | (op, negated) <- groups]

qiJSON :: QualifiedIdentifier -> Value
qiJSON (QualifiedIdentifier s n) = object ["schema" .= s, "name" .= n]

qualified :: QualifiedIdentifier -> Text
qualified (QualifiedIdentifier s n) = s <> "." <> n

str :: Text -> Text
str = id
