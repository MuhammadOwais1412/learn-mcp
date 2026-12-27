-- 0002: first normal form (1NF).
-- Rule: every cell holds one value, with no repeating groups.
-- staging.flat_sales breaks it where product_id, product_name, category_id,
-- category_name, quantity and unit_price hold several ';'-separated values.
-- Split those rows into one line per product and give each column its real
-- type. Customer and product facts still repeat on every line here, which is
-- what 2NF and 3NF remove next.
CREATE TABLE staging.sales_1nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  customer_id text NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  category_id text NOT NULL,
  category_name text NOT NULL,
  quantity integer NOT NULL,
  unit_price numeric(10, 2) NOT NULL,
  PRIMARY KEY (org_id, order_id, product_id),
  CHECK (quantity > 0),
  CHECK (unit_price >= 0)
);

INSERT INTO staging.sales_1nf (
  org_id, order_id, order_date, customer_id, customer_name, customer_email, customer_city,
  product_id, product_name, category_id, category_name, quantity, unit_price
)
SELECT
  trim(f.org_id),
  trim(f.order_id),
  trim(f.order_date)::date,
  trim(f.customer_id),
  trim(f.customer_name),
  trim(f.customer_email),
  trim(f.customer_city),
  trim(p.product_id),
  trim(p.product_name),
  trim(p.category_id),
  trim(p.category_name),
  trim(p.quantity)::integer,
  trim(p.unit_price)::numeric(10, 2)
FROM staging.flat_sales f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_id, ';'),
  string_to_array(f.product_name, ';'),
  string_to_array(f.category_id, ';'),
  string_to_array(f.category_name, ';'),
  string_to_array(f.quantity, ';'),
  string_to_array(f.unit_price, ';')
) AS p(product_id, product_name, category_id, category_name, quantity, unit_price);
