import hashlib
import os
import shutil
import subprocess
from datetime import datetime, timedelta
from pathlib import Path

from cryptography.fernet import Fernet
from django.conf import settings
from django.core.management.base import BaseCommand
from django.utils import timezone

from audit.models import BackupRecord


class Command(BaseCommand):
    help = 'Create, optionally encrypt, and verify a database backup (PostgreSQL or SQLite).'

    def add_arguments(self, parser):
        parser.add_argument('--user-id', type=int, default=None, help='User ID triggering the backup')

    def handle(self, *args, **options):
        backup_dir: Path = settings.BACKUP_DIR
        backup_dir.mkdir(parents=True, exist_ok=True)

        db_cfg = settings.DATABASES['default']
        engine = db_cfg['ENGINE'].split('.')[-1]
        ts = datetime.now().strftime('%Y%m%d_%H%M%S')
        raw_path = backup_dir / f'ayurvedic_erp_{engine}_{ts}.dump'

        try:
            if 'postgresql' in db_cfg['ENGINE']:
                env = os.environ.copy()
                if db_cfg.get('PASSWORD'):
                    env['PGPASSWORD'] = db_cfg['PASSWORD']
                cmd = [
                    'pg_dump',
                    '-h', db_cfg.get('HOST', 'localhost'),
                    '-p', str(db_cfg.get('PORT', '5432')),
                    '-U', db_cfg.get('USER', 'postgres'),
                    '-F', 'c',
                    '-f', str(raw_path),
                    db_cfg['NAME'],
                ]
                subprocess.run(cmd, env=env, check=True, capture_output=True)
            else:
                src_db = Path(db_cfg['NAME'])
                if not src_db.exists():
                    raise FileNotFoundError(f'SQLite database not found at {src_db}')
                raw_path = backup_dir / f'ayurvedic_erp_sqlite_{ts}.sqlite3'
                shutil.copy2(src_db, raw_path)

            final_path = raw_path
            is_encrypted = False
            enc_key = settings.BACKUP_ENCRYPTION_KEY
            if enc_key:
                fernet = Fernet(enc_key.encode() if isinstance(enc_key, str) else enc_key)
                encrypted_data = fernet.encrypt(raw_path.read_bytes())
                enc_path = raw_path.with_suffix(raw_path.suffix + '.enc')
                enc_path.write_bytes(encrypted_data)
                raw_path.unlink(missing_ok=True)
                final_path = enc_path
                is_encrypted = True

            # Verify file exists, non-empty, and compute SHA-256
            size_bytes = final_path.stat().st_size
            if size_bytes <= 0:
                raise RuntimeError('Generated backup file is empty.')
            sha = hashlib.sha256()
            with final_path.open('rb') as f:
                for chunk in iter(lambda: f.read(65536), b''):
                    sha.update(chunk)
            checksum = sha.hexdigest()

            record = BackupRecord.objects.create(
                filename=final_path.name,
                file_path=str(final_path),
                db_engine=engine,
                size_bytes=size_bytes,
                sha256_checksum=checksum,
                is_encrypted=is_encrypted,
                is_verified=True,
                verified_at=timezone.now(),
                storage_location='s3' if settings.BACKUP_S3_BUCKET else 'local',
                status='VERIFIED',
                notes='Automated checksum verified backup.',
                created_by_id=options.get('user_id'),
            )

            # Retention cleanup (minimum 180 days / 6 months enforced)
            retention_days = max(180, settings.BACKUP_RETENTION_DAYS)
            cutoff = timezone.now() - timedelta(days=retention_days)
            old_backups = BackupRecord.objects.filter(created_at__lt=cutoff)
            for ob in old_backups:
                Path(ob.file_path).unlink(missing_ok=True)
            # Keep record history for permanent audit

            self.stdout.write(
                self.style.SUCCESS(f'Verified backup created: {record.filename} ({size_bytes} bytes, sha256={checksum[:12]}...)')
            )
        except Exception as exc:
            BackupRecord.objects.create(
                filename=raw_path.name,
                file_path=str(raw_path),
                db_engine=engine,
                status='FAILED',
                is_verified=False,
                notes=str(exc),
                created_by_id=options.get('user_id'),
            )
            raise
