-- 0004: third normal form (3NF).
-- Rule: no non-key column depends on another non-key column. The 2NF staging
-- tables still repeat facts:
--   * orders_2nf: customer_name, customer_email and customer_city depend on
--     customer_id, not on the order. A customer appears on many orders, so
--     their city can disagree between rows (CUST-002 has Austin and Dallas).
--   * products_2nf: category_name depends on category_id, not on the product,
--     so the category name repeats on every product in that category.
-- Move customers and categories into their own tables and point orders and
-- products at them. Keep each company's rows apart by carrying org_id in
-- every primary key and foreign key.
CREATE TABLE categories (
  org_id text NOT NULL,
  category_id text NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name),
  CHECK (length(trim(name)) > 0)
);

CREATE TABLE customers (
  org_id text NOT NULL,
  customer_id text NOT NULL,
  name text NOT NULL,
  email text NOT NULL,
  city text NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email),
  CHECK (length(trim(name)) > 0),
  CHECK (length(trim(email)) > 0),
  CHECK (length(trim(city)) > 0)
);

CREATE TABLE products (
  org_id text NOT NULL,
  product_id text NOT NULL,
  name text NOT NULL,
  category_id text NOT NULL,
  list_price numeric(10, 2) NOT NULL,
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id),
  CHECK (length(trim(name)) > 0),
  CHECK (list_price >= 0)
);

CREATE TABLE orders (
  org_id text NOT NULL,
  order_id text NOT NULL,
  customer_id text NOT NULL,
  order_date date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id text NOT NULL,
  order_id text NOT NULL,
  product_id text NOT NULL,
  quantity integer NOT NULL,
  -- Kept on the order line on purpose: the price at the time of sale is a
  -- fact about this sale. If the catalog price in products.list_price changes
  -- later, past orders must keep the price the customer actually paid.
  unit_price numeric(10, 2) NOT NULL,
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id),
  CHECK (quantity > 0),
  CHECK (unit_price >= 0)
);

-- Categories first: products points at them.
INSERT INTO categories (org_id, category_id, name)
SELECT DISTINCT org_id, category_id, category_name
FROM staging.products_2nf;

-- One row per customer. Where the flat rows disagree (CUST-002 has Austin on
-- ORD-1006 and Dallas elsewhere), use the city on the customer's latest order.
INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_id)
  org_id, customer_id, customer_name, customer_email, customer_city
FROM staging.orders_2nf
ORDER BY org_id, customer_id, order_date DESC, order_id DESC;

-- Products point at categories and carry only the current catalog price.
INSERT INTO products (org_id, product_id, name, category_id, list_price)
SELECT org_id, product_id, product_name, category_id, list_price
FROM staging.products_2nf;

-- Orders point at customers instead of repeating their details.
INSERT INTO orders (org_id, order_id, customer_id, order_date)
SELECT org_id, order_id, customer_id, order_date
FROM staging.orders_2nf;

-- Order lines point at both orders and products, and keep the sale price.
INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT org_id, order_id, product_id, quantity, unit_price
FROM staging.order_items_2nf;

-- The intermediate normal-form tables have served their purpose. Keep
-- staging.flat_sales so the compare_designs tool can show the difference.
DROP TABLE staging.order_items_2nf;
DROP TABLE staging.products_2nf;
DROP TABLE staging.orders_2nf;
DROP TABLE staging.sales_1nf;
