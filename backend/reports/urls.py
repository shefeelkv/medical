from django.urls import path
from .views import DashboardView, DayCloseView, ProfitLossView, ReportView

urlpatterns = [
    path('dashboard/', DashboardView.as_view(), name='reports-dashboard'),
    path('profit-loss/', ProfitLossView.as_view(), name='reports-profit-loss'),
    path('day-close/', DayCloseView.as_view(), name='reports-day-close'),
    path('<str:report_type>/', ReportView.as_view(), name='reports-detail'),
]
