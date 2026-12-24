import json
import logging

from django.conf import settings
from django.db.models import Q, Sum

logger = logging.getLogger(__name__)


def is_push_configured() -> bool:
    return bool(settings.VAPID_PUBLIC_KEY and settings.VAPID_PRIVATE_KEY)


def _send_to_queryset(qs, title: str, body: str, url: str = '/', tag: str = 'my-synergy') -> int:
    if not is_push_configured():
        return 0
    try:
        from concurrent.futures import ThreadPoolExecutor
        from pywebpush import WebPushException, webpush
    except ImportError:
        logger.warning('pywebpush is not installed; skipping Web Push notification.')
        return 0

    subs = list(qs)
    if not subs:
        return 0

    payload = json.dumps({
        'title': title,
        'body': body,
        'url': url,
        'tag': tag,
        'icon': '/notif-icon.png',
        'badge': '/notif-badge.png',
    })
    vapid_claims = {'sub': settings.VAPID_SUBJECT or 'mailto:admin@mysynergy.local'}

    def _send_one(sub):
        try:
            webpush(
                subscription_info={
                    'endpoint': sub.endpoint,
                    'keys': {'p256dh': sub.p256dh, 'auth': sub.auth},
                },
                data=payload,
                vapid_private_key=settings.VAPID_PRIVATE_KEY,
                vapid_claims=vapid_claims,
                ttl=86400,
                timeout=1.5,
            )
            return 1
        except WebPushException as exc:
            status_code = getattr(getattr(exc, 'response', None), 'status_code', None)
            if status_code in (404, 410):
                sub.is_active = False
                sub.save(update_fields=['is_active', 'updated_at'])
            else:
                logger.warning('Web Push send failed (status=%s): %s', status_code, exc)
            return 0
        except Exception as exc:
            logger.warning('Web Push error: %s', exc)
            return 0

    if len(subs) == 1:
        return _send_one(subs[0])
    with ThreadPoolExecutor(max_workers=min(8, len(subs))) as pool:
        return sum(pool.map(_send_one, subs))


def send_push_to_roles(role_codes, title: str, body: str, url: str = '/', tag: str = 'my-synergy') -> int:
    try:
        from .models import Notification, PushSubscription, User
        user_q = Q(roles__code__in=list(role_codes))
        if 'ADMIN' in role_codes:
            user_q |= Q(is_superuser=True)
        users = list(User.objects.filter(is_active=True).filter(user_q).distinct())
        if not users:
            return 0
        Notification.objects.bulk_create([
            Notification(
                user=u,
                title=title[:160],
                body=body[:400],
                url=(url or '/')[:255],
                tag=(tag or '')[:80],
            )
            for u in users
        ])
        qs = PushSubscription.objects.filter(is_active=True, user__in=users)
        return _send_to_queryset(qs, title=title, body=body, url=url, tag=tag)
    except Exception as exc:
        logger.warning('send_push_to_roles failed: %s', exc)
        return 0


def send_push_to_user(user, title: str, body: str, url: str = '/', tag: str = 'my-synergy-test') -> int:
    try:
        from .models import Notification, PushSubscription
        Notification.objects.create(
            user=user,
            title=title[:160],
            body=body[:400],
            url=(url or '/')[:255],
            tag=(tag or '')[:80],
        )
        qs = PushSubscription.objects.filter(is_active=True, user=user)
        return _send_to_queryset(qs, title=title, body=body, url=url, tag=tag)
    except Exception as exc:
        logger.warning('send_push_to_user failed: %s', exc)
        return 0


def notify_low_stock_products(products) -> None:
    try:
        from django.db.models.functions import Coalesce
        from products.models import Product

        prod_ids = list({p.id for p in products if p})
        if not prod_ids:
            return
        rows = (
            Product.objects.filter(id__in=prod_ids)
            .annotate(avail=Coalesce(Sum('stock_batches__quantity_available'), 0))
            .values('name', 'base_unit', 'min_stock_level', 'avail')
        )
        low_names = [
            f"{r['name']} ({r['avail']} {r['base_unit']})"
            for r in rows
            if (r['avail'] or 0) <= (r['min_stock_level'] or 0)
        ]
        if low_names:
            body = ', '.join(low_names[:3])
            if len(low_names) > 3:
                body += f' +{len(low_names) - 3} more'
            send_push_to_roles(
                ['ADMIN'],
                title='Low Stock Alert',
                body=body,
                url='/stock',
                tag='low-stock',
            )
    except Exception as exc:
        logger.warning('notify_low_stock_products failed: %s', exc)
