-- 0001: the messy sales spreadsheet, loaded as-is into a staging schema.
-- Every column is text, as a spreadsheet export arrives. One row usually holds
-- one order line, but a few rows pack several products into one cell with ';'.
-- Customer and product details repeat on every row, and one customer appears
-- with two different cities (ORD-1006 has Austin instead of Dallas).
CREATE SCHEMA staging;

CREATE TABLE staging.flat_sales (
  org_id text NOT NULL DEFAULT 'demo',
  order_id text,
  order_date text,
  customer_id text,
  customer_name text,
  customer_email text,
  customer_city text,
  product_id text,
  product_name text,
  category_id text,
  category_name text,
  quantity text,
  unit_price text
);

INSERT INTO staging.flat_sales (
  org_id, order_id, order_date, customer_id, customer_name, customer_email, customer_city,
  product_id, product_name, category_id, category_name, quantity, unit_price
) VALUES
  ('demo', 'ORD-1001', '2025-01-10', 'CUST-001', 'Ava Thompson', 'ava.thompson@example.com', 'Austin',
   'PROD-001', 'Notebook', 'CAT-01', 'Office Supplies', '10', '6.50'),
  ('demo', 'ORD-1001', '2025-01-10', 'CUST-001', 'Ava Thompson', 'ava.thompson@example.com', 'Austin',
   'PROD-002', 'Gel Pens (12-pack)', 'CAT-01', 'Office Supplies', '5', '12.00'),
  ('demo', 'ORD-1002', '2025-01-22', 'CUST-002', 'Liam Chen', 'liam.chen@example.com', 'Dallas',
   'PROD-004', 'USB-C Hub', 'CAT-02', 'Electronics', '2', '45.00'),
  ('demo', 'ORD-1003', '2025-02-05', 'CUST-003', 'Noah Patel', 'noah.patel@example.com', 'Houston',
   'PROD-006', 'Desk Lamp', 'CAT-03', 'Furniture', '3', '30.00'),
  ('demo', 'ORD-1003', '2025-02-05', 'CUST-003', 'Noah Patel', 'noah.patel@example.com', 'Houston',
   'PROD-001', 'Notebook', 'CAT-01', 'Office Supplies', '4', '6.50'),
  ('demo', 'ORD-1004', '2025-02-19', 'CUST-001', 'Ava Thompson', 'ava.thompson@example.com', 'Austin',
   'PROD-009', 'Coffee Beans', 'CAT-04', 'Breakroom', '6', '14.00'),
  -- Repeating group: two products packed into one cell.
  ('demo', 'ORD-1005', '2025-03-12', 'CUST-004', 'Emma Garcia', 'emma.garcia@example.com', 'Austin',
   'PROD-007; PROD-008', 'Standing Desk; Monitor Arm', 'CAT-03; CAT-03', 'Furniture; Furniture', '1; 1', '350.00; 90.00'),
  -- Inconsistent city for CUST-002 (Liam Chen is in Dallas on every other row).
  ('demo', 'ORD-1006', '2025-03-27', 'CUST-002', 'Liam Chen', 'liam.chen@example.com', 'Austin',
   'PROD-005', 'Wireless Mouse', 'CAT-02', 'Electronics', '2', '25.00'),
  ('demo', 'ORD-1007', '2025-04-08', 'CUST-005', 'Sophia Kim', 'sophia.kim@example.com', 'Dallas',
   'PROD-010', 'Green Tea Box', 'CAT-04', 'Breakroom', '5', '8.00'),
  ('demo', 'ORD-1007', '2025-04-08', 'CUST-005', 'Sophia Kim', 'sophia.kim@example.com', 'Dallas',
   'PROD-003', 'Binder Clips', 'CAT-01', 'Office Supplies', '4', '4.50'),
  ('demo', 'ORD-1008', '2025-04-21', 'CUST-003', 'Noah Patel', 'noah.patel@example.com', 'Houston',
   'PROD-004', 'USB-C Hub', 'CAT-02', 'Electronics', '3', '45.00'),
  ('demo', 'ORD-1009', '2025-05-06', 'CUST-006', 'Mason Brooks', 'mason.brooks@example.com', 'Houston',
   'PROD-002', 'Gel Pens (12-pack)', 'CAT-01', 'Office Supplies', '10', '12.00'),
  ('demo', 'ORD-1009', '2025-05-06', 'CUST-006', 'Mason Brooks', 'mason.brooks@example.com', 'Houston',
   'PROD-001', 'Notebook', 'CAT-01', 'Office Supplies', '20', '6.50'),
  -- Repeating group: two products packed into one cell.
  ('demo', 'ORD-1010', '2025-05-20', 'CUST-004', 'Emma Garcia', 'emma.garcia@example.com', 'Austin',
   'PROD-009; PROD-010', 'Coffee Beans; Green Tea Box', 'CAT-04; CAT-04', 'Breakroom; Breakroom', '4; 3', '14.00; 8.00'),
  ('demo', 'ORD-1011', '2025-06-11', 'CUST-001', 'Ava Thompson', 'ava.thompson@example.com', 'Austin',
   'PROD-006', 'Desk Lamp', 'CAT-03', 'Furniture', '2', '30.00'),
  ('demo', 'ORD-1012', '2025-06-24', 'CUST-005', 'Sophia Kim', 'sophia.kim@example.com', 'Dallas',
   'PROD-005', 'Wireless Mouse', 'CAT-02', 'Electronics', '4', '25.00'),
  ('demo', 'ORD-1012', '2025-06-24', 'CUST-005', 'Sophia Kim', 'sophia.kim@example.com', 'Dallas',
   'PROD-004', 'USB-C Hub', 'CAT-02', 'Electronics', '1', '45.00'),
  ('demo', 'ORD-1013', '2025-07-09', 'CUST-002', 'Liam Chen', 'liam.chen@example.com', 'Dallas',
   'PROD-008', 'Monitor Arm', 'CAT-03', 'Furniture', '2', '90.00'),
  ('demo', 'ORD-1014', '2025-07-23', 'CUST-003', 'Noah Patel', 'noah.patel@example.com', 'Houston',
   'PROD-001', 'Notebook', 'CAT-01', 'Office Supplies', '8', '6.50'),
  ('demo', 'ORD-1014', '2025-07-23', 'CUST-003', 'Noah Patel', 'noah.patel@example.com', 'Houston',
   'PROD-002', 'Gel Pens (12-pack)', 'CAT-01', 'Office Supplies', '2', '12.00'),
  ('demo', 'ORD-1015', '2025-08-05', 'CUST-006', 'Mason Brooks', 'mason.brooks@example.com', 'Houston',
   'PROD-007', 'Standing Desk', 'CAT-03', 'Furniture', '1', '350.00'),
  ('demo', 'ORD-1016', '2025-08-19', 'CUST-004', 'Emma Garcia', 'emma.garcia@example.com', 'Austin',
   'PROD-003', 'Binder Clips', 'CAT-01', 'Office Supplies', '10', '4.50'),
  ('demo', 'ORD-1016', '2025-08-19', 'CUST-004', 'Emma Garcia', 'emma.garcia@example.com', 'Austin',
   'PROD-009', 'Coffee Beans', 'CAT-04', 'Breakroom', '2', '14.00'),
  -- Repeating group: two products packed into one cell.
  ('demo', 'ORD-1017', '2025-09-10', 'CUST-001', 'Ava Thompson', 'ava.thompson@example.com', 'Austin',
   'PROD-004; PROD-005', 'USB-C Hub; Wireless Mouse', 'CAT-02; CAT-02', 'Electronics; Electronics', '2; 1', '45.00; 25.00'),
  ('demo', 'ORD-1018', '2025-09-25', 'CUST-005', 'Sophia Kim', 'sophia.kim@example.com', 'Dallas',
   'PROD-010', 'Green Tea Box', 'CAT-04', 'Breakroom', '8', '8.00'),
  ('demo', 'ORD-1019', '2025-10-08', 'CUST-003', 'Noah Patel', 'noah.patel@example.com', 'Houston',
   'PROD-006', 'Desk Lamp', 'CAT-03', 'Furniture', '4', '30.00'),
  ('demo', 'ORD-1020', '2025-10-22', 'CUST-002', 'Liam Chen', 'liam.chen@example.com', 'Dallas',
   'PROD-001', 'Notebook', 'CAT-01', 'Office Supplies', '6', '6.50'),
  ('demo', 'ORD-1020', '2025-10-22', 'CUST-002', 'Liam Chen', 'liam.chen@example.com', 'Dallas',
   'PROD-003', 'Binder Clips', 'CAT-01', 'Office Supplies', '6', '4.50'),
  ('demo', 'ORD-1021', '2025-11-06', 'CUST-006', 'Mason Brooks', 'mason.brooks@example.com', 'Houston',
   'PROD-005', 'Wireless Mouse', 'CAT-02', 'Electronics', '3', '25.00'),
  ('demo', 'ORD-1021', '2025-11-06', 'CUST-006', 'Mason Brooks', 'mason.brooks@example.com', 'Houston',
   'PROD-002', 'Gel Pens (12-pack)', 'CAT-01', 'Office Supplies', '4', '12.00'),
  ('demo', 'ORD-1022', '2025-11-18', 'CUST-004', 'Emma Garcia', 'emma.garcia@example.com', 'Austin',
   'PROD-008', 'Monitor Arm', 'CAT-03', 'Furniture', '1', '90.00'),
  ('demo', 'ORD-1023', '2025-12-03', 'CUST-005', 'Sophia Kim', 'sophia.kim@example.com', 'Dallas',
   'PROD-007', 'Standing Desk', 'CAT-03', 'Furniture', '1', '350.00'),
  ('demo', 'ORD-1024', '2025-12-16', 'CUST-001', 'Ava Thompson', 'ava.thompson@example.com', 'Austin',
   'PROD-009', 'Coffee Beans', 'CAT-04', 'Breakroom', '10', '14.00'),
  ('demo', 'ORD-1024', '2025-12-16', 'CUST-001', 'Ava Thompson', 'ava.thompson@example.com', 'Austin',
   'PROD-010', 'Green Tea Box', 'CAT-04', 'Breakroom', '5', '8.00');
