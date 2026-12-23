# VaidyaERP — Ayurvedic Products Distribution Management System

A full-stack, mobile-first ERP built with **Django + Django REST Framework + PostgreSQL** and **React + Vite + Tailwind CSS + PWA + IndexedDB** for Ayurvedic product distribution across routes and shops in Kerala.

## Key Features
- **Authentication & Multi-Role RBAC**: JWT access/refresh tokens with rotation & blacklist; Admin, Sales Staff, and Delivery Staff roles (users can hold multiple roles).
- **Dashboard**: Real DB-aggregated today/month sales, collections, outstanding credit, pending deliveries, low-stock & near-expiry alerts, 7-day trend chart, and recent ledger transactions.
- **Routes & Shops**: Ordered visit sequences (`Edappal → Changaramkulam`), daily Visited/Not Visited tracking, search/filter, shop details with full orders, payments, and running ledger balance.
- **Products & Shop-Specific Pricing**: Single base-unit inventory per product with configurable Box conversion (e.g. `1 Box = 12 Pieces`). Per-shop special price overrides auto-fetched at order time without mutating historical order prices.
- **Purchases**: Separate **Wholesale** (owned inventory) and **Consignment** (supplier-owned, tracks sold/returned/unsold quantities and settlements).
- **Inventory & FEFO**: Atomic, transaction-safe `StockBatch` + immutable `InventoryTransaction` log with **First Expiry, First Out (FEFO)** allocation and negative-stock prevention.
- **Orders & Partial Deliveries**: Fast mobile order entry, repeat orders (new or append to pending), partial/full deliveries. **Only delivered quantities create sales receivables in the shop ledger.**
- **Payments, Credit & Immutable Ledger**: Cash/UPI/Bank Transfer/Other, advance payments, payment reversals (deletions blocked on historical payments), sales returns, and server-calculated balances.
- **Reports & Exports**: 13+ business reports (sales, shop, product, route, staff, credit, collection, stock, purchase, expiry, profit) with **Excel (`.xlsx`)** and **PDF (`.pdf`)** downloads.
- **Offline PWA Support**: Installable on Android, caches shops/products/routes in IndexedDB, queues offline order drafts, and syncs idempotently via `client_offline_id`.
- **GST-Ready Architecture**: HSN codes, GST rates, CGST/SGST/IGST/invoice fields pre-built and inactive until `GST_ENABLED=True`.
- **Permanent Retention & Verified Backups**: Daily checksum-verified (optionally Fernet-encrypted) backup command + restore procedure with 180+ day retention.

## Local Quick Start

### 1. Backend (Django)
```powershell
cd backend
.\.venv\Scripts\python.exe manage.py migrate
.\.venv\Scripts\python.exe manage.py seed_demo
.\.venv\Scripts\python.exe manage.py runserver 8000
```
Default local dev credentials (created by `seed_demo`):
- **Admin**: `admin` / `admin123`
- **Sales**: `arun` / `sales123`
- **Delivery**: `rafeeq` / `delivery123`

> **Note:** Local development defaults to `USE_SQLITE=True` when PostgreSQL isn't installed locally. Set `USE_SQLITE=False` or provide `DATABASE_URL` in `backend/.env` to connect to PostgreSQL (see [backend/.env.example](backend/.env.example)).

### 2. Frontend (React + Vite)
```powershell
cd frontend
npm run dev
```
Open `http://localhost:5173`. Vite proxies `/api` requests to `http://127.0.0.1:8000`.

### 3. Running Tests & Build
```powershell
cd backend
.\.venv\Scripts\python.exe manage.py test sales

cd ..\frontend
npm run build
```

See [docs/DEPLOYMENT_AND_RECOVERY.md](docs/DEPLOYMENT_AND_RECOVERY.md) for production deployment, PostgreSQL setup, automated encrypted backups, and disaster recovery instructions.
