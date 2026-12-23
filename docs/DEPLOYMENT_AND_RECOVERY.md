# Deployment, Backup & Disaster Recovery Guide

## 1. Production Architecture
- **Frontend**: Vercel (static build from `frontend/dist`, SPA rewrite in `frontend/vercel.json`).
- **Backend**: Cloud VPS (Ubuntu) running Gunicorn behind Nginx with HTTPS (Let's Encrypt).
- **Database**: Managed PostgreSQL (e.g., Neon, Supabase, DigitalOcean, RDS, or Hetzner Managed Postgres).
- **Backup Storage**: Separate cloud object storage bucket (S3 / Cloudflare R2 / Backblaze B2), encrypted with Fernet before upload.

## 2. Backend Environment Setup
Copy `backend/.env.example` to `backend/.env` and set production values:
- `DJANGO_DEBUG=False`
- `DJANGO_SECRET_KEY=<long random secret>`
- `DJANGO_ALLOWED_HOSTS=api.yourdomain.com`
- `CORS_ALLOWED_ORIGINS=https://app.yourdomain.com`
- `USE_SQLITE=False`
- `DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/ayurvedic_erp`
- `BACKUP_ENCRYPTION_KEY=<generate via python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())">`
- `BACKUP_RETENTION_DAYS=180` (minimum 6 months guaranteed retention)

Run migrations & collect static files:
```bash
cd backend
source .venv/bin/activate
pip install -r requirements.txt
python manage.py migrate
python manage.py collectstatic --noinput
gunicorn config.wsgi:application --bind 0.0.0.0:8000 --workers 3
```

## 3. Frontend Deployment (Vercel)
1. Import repository in Vercel with Root Directory set to `frontend`.
2. Add environment variable:
   - `VITE_API_BASE_URL=https://api.yourdomain.com/api`
3. Build command: `npm run build`, Output directory: `dist`.

## 4. Automated Daily Backups & Verification
Create a daily cron job on the backend VPS (`crontab -e`):
```cron
30 2 * * * cd /srv/vaidyaerp/backend && /srv/vaidyaerp/backend/.venv/bin/python manage.py backup_db >> /var/log/vaidyaerp_backup.log 2>&1
```
What `backup_db` guarantees:
1. Dumps PostgreSQL in custom compressed format (`pg_dump -F c`).
2. Encrypts the dump file using `BACKUP_ENCRYPTION_KEY` (Fernet symmetric encryption).
3. Computes SHA-256 checksum, verifies non-empty file size, and logs the verified record in `audit.BackupRecord`.
4. Retains backups for at least 180 days (6 months). Permanent database records (orders, deliveries, payments, ledgers, purchases, stock movements, audit logs) are **never** auto-deleted.

> Sync `BACKUP_DIR` to separate object storage immediately after each backup (e.g. `rclone copy /srv/vaidyaerp/backups r2:vaidyaerp-backups/`).

## 5. Full Database Recovery Procedure
1. Download the desired verified backup file from object storage.
2. Verify its SHA-256 checksum matches the record in `BackupRecord` (or run `Verify` from **Settings → Verified Backups**).
3. Run the administrator CLI restore command:
   ```bash
   python manage.py restore_db /path/to/ayurvedic_erp_postgresql_YYYYMMDD_HHMMSS.dump.enc --confirm
   ```
4. Restart Gunicorn and verify `/api/health/`, recent orders, and shop ledger totals.
5. Record the recovery test date and outcome in your operations log.

## 6. Security Checklist
- Never commit `.env`, backup files, or encryption keys to GitHub.
- Rotate `DJANGO_SECRET_KEY` and DB credentials if ever exposed.
- Run periodic restore drills onto a staging database to verify backup integrity.
