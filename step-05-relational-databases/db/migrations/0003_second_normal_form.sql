-- 0003: second normal form (2NF).
-- Rule: with a composite key, every non-key column must depend on the whole
-- key, not part of it. In staging.sales_1nf the key is
-- (org_id, order_id, product_id), yet:
--   * order_date depends only on (org_id, order_id);
--   * product_name, category_id, category_name and the catalog price depend
--     only on (org_id, product_id);
--   * customer_id is an order fact, not a line fact.
-- Split orders, products and order lines into their own tables connected by
-- keys. Customer details still repeat across orders, and category_name still
-- repeats across products; 3NF removes those transitive dependencies next.
CREATE TABLE staging.orders_2nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  customer_id text NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE staging.products_2nf (
  org_id text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  category_id text NOT NULL,
  category_name text NOT NULL,
  list_price numeric(10, 2) NOT NULL,
  PRIMARY KEY (org_id, product_id),
  CHECK (list_price >= 0)
);

CREATE TABLE staging.order_items_2nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  product_id text NOT NULL,
  quantity integer NOT NULL,
  unit_price numeric(10, 2) NOT NULL,
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES staging.orders_2nf (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES staging.products_2nf (org_id, product_id),
  CHECK (quantity > 0),
  CHECK (unit_price >= 0)
);

-- One row per order: order facts now live only here.
INSERT INTO staging.orders_2nf (
  org_id, order_id, order_date, customer_id, customer_name, customer_email, customer_city
)
SELECT DISTINCT
  org_id, order_id, order_date, customer_id, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

-- One row per product: product facts now live only here.
INSERT INTO staging.products_2nf (
  org_id, product_id, product_name, category_id, category_name, list_price
)
SELECT DISTINCT
  org_id, product_id, product_name, category_id, category_name, unit_price
FROM staging.sales_1nf;

-- One row per product on an order: quantity and the price paid belong to the
-- order line itself, so they stay keyed by the whole key.
INSERT INTO staging.order_items_2nf (org_id, order_id, product_id, quantity, unit_price)
SELECT org_id, order_id, product_id, quantity, unit_price
FROM staging.sales_1nf;
