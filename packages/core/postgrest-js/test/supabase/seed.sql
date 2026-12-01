INSERT INTO
    public.users (username, status, age_range, catchphrase, data)
VALUES
    ('supabot', 'ONLINE', '[1,2)'::int4range, 'fat cat'::tsvector, NULL),
    ('kiwicopple', 'OFFLINE', '[25,35)'::int4range, 'cat bat'::tsvector, NUlL),
    ('awailas', 'ONLINE', '[25,35)'::int4range, 'bat rat'::tsvector, NULL),
    ('dragarcia', 'ONLINE', '[20,30)'::int4range, 'rat fat'::tsvector, NULL),
    ('jsonuser', 'ONLINE', '[20,30)'::int4range, 'json test'::tsvector, '{"foo": "string value", "fooRecord": {"bar": {"nested": "value"}, "baz": "string value"}}'::jsonb),
    ('jsonusernull', 'ONLINE', '[20,30)'::int4range, 'json null test'::tsvector, '{"foo": "string value", "bar": null, "en": "ONE", "fooRecord": {"bar": null, "baz": "string value"}}'::jsonb),
    ('jsonuserobj', 'ONLINE', '[20,30)'::int4range, 'json obj test'::tsvector, '{"bar": {"baz": 42}, "en": "TWO", "fooRecord": {"bar": {"nested": "deep"}, "baz": "test"}}'::jsonb),
    ('jsonusermissing', 'ONLINE', '[20,30)'::int4range, 'json missing test'::tsvector, '{"foo": "string", "en": "THREE"}'::jsonb);

INSERT INTO
    public.users_with_required_json (username, required_data)
VALUES
    ('testuser1', '{"id": 1, "name": "testuser1", "nested": {"value": "test", "count": 10}, "status": "ACTIVE"}'::jsonb),
    ('testuser2', '{"id": 2, "name": "testuser2", "nested": {"value": "data", "count": 20}, "status": "INACTIVE"}'::jsonb),
    ('testuser3', '{"id": 3, "name": "testuser3", "nested": {"value": "info", "count": 30}, "status": "ACTIVE"}'::jsonb);

INSERT INTO
    public.channels (slug)
VALUES
    ('public'),
    ('random'),
    ('other');

INSERT INTO
    public.messages (message, channel_id, username)
VALUES
    ('Hello World 👋', 1, 'supabot'),
    ('Perfection is attained, not when there is nothing more to add, but when there is nothing left to take away.', 2, 'supabot'),
    ('Some message on channel without details', 3, 'supabot'),
    ('Some message on channel without details', 3, 'supabot');

INSERT INTO
    personal.users (username, status, age_range)
VALUES
    ('supabot', 'ONLINE', '[1,2)'::int4range),
    ('kiwicopple', 'OFFLINE', '[25,35)'::int4range),
    ('awailas', 'ONLINE', '[25,35)'::int4range),
    ('dragarcia', 'ONLINE', '[20,30)'::int4range),
    ('leroyjenkins', 'ONLINE', '[20,40)'::int4range);

INSERT INTO shops(id, address, shop_geom)
VALUES
  (1, '1369 Cambridge St', 'SRID=4326;POINT(-71.10044 42.373695)');

INSERT INTO public.channel_details (id, details)
VALUES
    (1, 'Details for public channel'),
    (2, 'Details for random channel');

INSERT INTO user_profiles (id, username)
VALUES
  (1, 'supabot'),
  (2, NULL);

INSERT INTO best_friends(id, first_user, second_user, third_wheel)
VALUES
  (1, 'supabot', 'kiwicopple', 'awailas'),
  (2, 'supabot', 'awailas', NULL);

INSERT INTO public.collections (id, description, parent_id)
VALUES
  (1, 'Root Collection', NULL),
  (2, 'Child of Root', 1),
  (3, 'Another Child of Root', 1),
  (4, 'Grandchild', 2),
  (5, 'Sibling of Grandchild', 2),
  (6, 'Child of Another Root', 3);

INSERT INTO public.lab (id, name, type, parent, main)
VALUES
  (1, 'Main Board', 'board', NULL, NULL),
  (2, 'First Task', 'task', 1, NULL);

-- Insert sample products
INSERT INTO public.products (id, name, description, price)
VALUES
  (1, 'Laptop', 'High-performance laptop', 999.99),
  (2, 'Smartphone', 'Latest model smartphone', 699.99),
  (3, 'Headphones', 'Noise-cancelling headphones', 199.99);

-- Insert sample categories
INSERT INTO public.categories (id, name, description)
VALUES
  (1, 'Electronics', 'Electronic devices and gadgets'),
  (2, 'Computers', 'Computer and computer accessories'),
  (3, 'Audio', 'Audio equipment');

-- Insert product-category relationships
INSERT INTO public.product_categories (product_id, category_id)
VALUES
  (1, 1), -- Laptop is in Electronics
  (1, 2), -- Laptop is also in Computers
  (2, 1), -- Smartphone is in Electronics
  (3, 1), -- Headphones are in Electronics
  (3, 3); -- Headphones are also in Audio

INSERT INTO public.cornercase (id, array_column)
VALUES
  (1, ARRAY['test', 'one']),
  (2, ARRAY['another']),
  (3, ARRAY['test2']);

-- Insert sample hotels
INSERT INTO hotel (id, name)
VALUES
  (1, 'Sunset Resort'),
  (2, 'Mountain View Hotel'),
  (3, 'Beachfront Inn'),
  (4, NULL);

-- Insert bookings with various relationship scenarios
INSERT INTO booking (id, hotel_id)
VALUES
  (1, 1),                -- Valid booking for Sunset Resort
  (2, 1),                -- Another booking for Sunset Resort (duplicate reference)
  (3, 2),                -- Booking for Mountain View Hotel
  (4, NULL),             -- Booking with no hotel (null reference)
  (5, 3),                -- Booking for Beachfront Inn
  (6, 1),                -- Third booking for Sunset Resort
  (7, NULL),             -- Another booking with no hotel
  (8, 4);                -- Booking for hotel with null name

-- Insert users audit
INSERT INTO public.users_audit (id, previous_value)
VALUES
  (1, 42),
  (2, 42),
  (3, 42),
  (4, 42),
  (5, 42);

-- Insert events test data
INSERT INTO public.events (created_at, event_type, data)
VALUES
  ('2024-06-15', 'login', '{"user": "alice"}'),
  ('2025-03-20', 'logout', '{"user": "bob"}');
