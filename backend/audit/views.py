import os
from django.conf import settings
from django.core.management import call_command
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsAdminRole
from .models import AuditLog, BackupRecord
from .utils import log_audit


class AuditLogSerializer(serializers.ModelSerializer):
    username = serializers.CharField(source='user.username', read_only=True, default='System')

    class Meta:
        model = AuditLog
        fields = [
            'id', 'user', 'username', 'action', 'entity_type', 'entity_id',
            'summary', 'old_data', 'new_data', 'ip_address', 'created_at',
        ]


class BackupRecordSerializer(serializers.ModelSerializer):
    created_by_name = serializers.CharField(source='created_by.username', read_only=True, default='System')

    class Meta:
        model = BackupRecord
        fields = [
            'id', 'filename', 'db_engine', 'size_bytes', 'sha256_checksum',
            'is_encrypted', 'is_verified', 'storage_location', 'status',
            'notes', 'verified_at', 'created_by_name', 'created_at',
        ]


class AuditLogViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = AuditLog.objects.select_related('user').all()
    serializer_class = AuditLogSerializer
    permission_classes = [IsAdminRole]
    filterset_fields = ['action', 'entity_type', 'entity_id']
    search_fields = ['summary', 'entity_type', 'entity_id', 'user__username']


class BackupViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = BackupRecord.objects.select_related('created_by').all()
    serializer_class = BackupRecordSerializer
    permission_classes = [IsAdminRole]

    @action(detail=False, methods=['post'])
    def run_backup(self, request):
        if os.environ.get('VERCEL'):
            return Response(
                {
                    'detail': (
                        'Your cloud database (Neon PostgreSQL) is backed up automatically. '
                        'Local file backups are only used on self-hosted servers.'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            call_command('backup_db', user_id=request.user.id)
            latest = BackupRecord.objects.order_by('-created_at').first()
            log_audit(
                user=request.user,
                action='BACKUP',
                entity_type='BackupRecord',
                entity_id=latest.id if latest else 'new',
                summary=f'Triggered database backup: {latest.filename if latest else "unknown"}',
                request=request,
            )
            return Response(BackupRecordSerializer(latest).data, status=status.HTTP_201_CREATED)
        except Exception as exc:
            return Response({'detail': f'Backup failed: {exc}'}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    @action(detail=True, methods=['post'])
    def verify(self, request, pk=None):
        import hashlib
        from pathlib import Path
        from django.utils import timezone

        record = self.get_object()
        path = Path(record.file_path)
        if not path.exists():
            record.is_verified = False
            record.status = 'FAILED'
            record.notes = 'Backup file not found on disk.'
            record.save(update_fields=['is_verified', 'status', 'notes'])
            return Response({'detail': 'Backup file not found.'}, status=status.HTTP_404_NOT_FOUND)

        sha = hashlib.sha256()
        with path.open('rb') as f:
            for chunk in iter(lambda: f.read(65536), b''):
                sha.update(chunk)
        digest = sha.hexdigest()
        if digest != record.sha256_checksum:
            record.is_verified = False
            record.status = 'FAILED'
            record.notes = 'Checksum mismatch during verification.'
            record.save(update_fields=['is_verified', 'status', 'notes'])
            return Response({'detail': 'Checksum mismatch!'}, status=status.HTTP_400_BAD_REQUEST)

        record.is_verified = True
        record.status = 'VERIFIED'
        record.verified_at = timezone.now()
        record.save(update_fields=['is_verified', 'status', 'verified_at'])
        return Response(BackupRecordSerializer(record).data)


class SystemConfigView(APIView):
    def get(self, request):
        return Response(
            {
                'business_name': settings.BUSINESS_NAME,
                'business_address': settings.BUSINESS_ADDRESS,
                'business_phone': settings.BUSINESS_PHONE,
                'business_gstin': settings.BUSINESS_GSTIN,
                'gst_enabled': settings.GST_ENABLED,
                'backup_retention_days': settings.BACKUP_RETENTION_DAYS,
                'backup_encrypted_configured': bool(settings.BACKUP_ENCRYPTION_KEY),
                'managed_cloud_backups': bool(os.environ.get('VERCEL')),
                'db_engine': settings.DATABASES['default']['ENGINE'].split('.')[-1],
                'currency': 'INR',
                'currency_symbol': '₹',
            }
        )
