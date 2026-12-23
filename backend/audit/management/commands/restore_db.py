import os
import shutil
import subprocess
from pathlib import Path

from cryptography.fernet import Fernet
from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from audit.models import BackupRecord


class Command(BaseCommand):
    help = 'Restore database from a verified backup file (Administrator CLI recovery).'

    def add_arguments(self, parser):
        parser.add_argument('backup_file', type=str, help='Path to backup file')
        parser.add_argument('--confirm', action='store_true', help='Confirm destructive restore')

    def handle(self, *args, **options):
        if not options['confirm']:
            raise CommandError('Add --confirm to proceed with database restore.')
        src = Path(options['backup_file'])
        if not src.exists():
            raise CommandError(f'Backup file not found: {src}')

        temp_file = None
        restore_path = src
        if src.suffix == '.enc':
            enc_key = settings.BACKUP_ENCRYPTION_KEY
            if not enc_key:
                raise CommandError('BACKUP_ENCRYPTION_KEY is required to decrypt .enc backup.')
            fernet = Fernet(enc_key.encode() if isinstance(enc_key, str) else enc_key)
            decrypted = fernet.decrypt(src.read_bytes())
            temp_file = src.with_suffix('')
            temp_file.write_bytes(decrypted)
            restore_path = temp_file

        db_cfg = settings.DATABASES['default']
        try:
            if 'postgresql' in db_cfg['ENGINE']:
                env = os.environ.copy()
                if db_cfg.get('PASSWORD'):
                    env['PGPASSWORD'] = db_cfg['PASSWORD']
                cmd = [
                    'pg_restore', '--clean', '--if-exists',
                    '-h', db_cfg.get('HOST', 'localhost'),
                    '-p', str(db_cfg.get('PORT', '5432')),
                    '-U', db_cfg.get('USER', 'postgres'),
                    '-d', db_cfg['NAME'],
                    str(restore_path),
                ]
                subprocess.run(cmd, env=env, check=True)
            else:
                dest = Path(db_cfg['NAME'])
                shutil.copy2(restore_path, dest)

            BackupRecord.objects.filter(filename=src.name).update(status='RESTORED')
            self.stdout.write(self.style.SUCCESS(f'Database restored successfully from {src.name}'))
        finally:
            if temp_file and temp_file.exists():
                temp_file.unlink(missing_ok=True)
