from rest_framework import serializers
from .models import Role, User


class RoleSerializer(serializers.ModelSerializer):
    class Meta:
        model = Role
        fields = ['id', 'code', 'name', 'description']


class UserSerializer(serializers.ModelSerializer):
    roles = RoleSerializer(many=True, read_only=True)
    role_codes = serializers.ListField(
        child=serializers.CharField(), write_only=True, required=False
    )
    password = serializers.CharField(write_only=True, required=False, min_length=6)
    assigned_role_codes = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = [
            'id', 'username', 'email', 'full_name', 'phone',
            'is_active', 'roles', 'role_codes', 'assigned_role_codes',
            'password', 'last_login', 'created_at', 'updated_at',
        ]
        read_only_fields = ['last_login', 'created_at', 'updated_at']

    def get_assigned_role_codes(self, obj):
        return obj.role_codes

    def create(self, validated_data):
        role_codes = validated_data.pop('role_codes', [])
        password = validated_data.pop('password', None)
        user = User(**validated_data)
        if password:
            user.set_password(password)
        else:
            user.set_unusable_password()
        user.save()
        if role_codes:
            roles = Role.objects.filter(code__in=role_codes)
            user.roles.set(roles)
        return user

    def update(self, instance, validated_data):
        role_codes = validated_data.pop('role_codes', None)
        password = validated_data.pop('password', None)
        for attr, val in validated_data.items():
            setattr(instance, attr, val)
        if password:
            instance.set_password(password)
        instance.save()
        if role_codes is not None:
            roles = Role.objects.filter(code__in=role_codes)
            instance.roles.set(roles)
        return instance


class ProfileSerializer(serializers.ModelSerializer):
    roles = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = ['id', 'username', 'email', 'full_name', 'phone', 'roles', 'is_superuser']
        read_only_fields = ['id', 'username', 'roles', 'is_superuser']

    def get_roles(self, obj):
        codes = obj.role_codes
        if obj.is_superuser and 'ADMIN' not in codes:
            codes.append('ADMIN')
        return codes
