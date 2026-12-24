# Copyright (c) 2026 Flisk Landscape contributors
# SPDX-License-Identifier: MIT
"""Direct tests for get_backend_traefik_labels in docker networking traefik.star.

Pins the exact label map generated for backend services, covering:
- Standard backend without explicit manifest route
- Backend with explicit manifest route (traefik.host and traefik.pathPrefix)
- Shared stack backend with and without explicit route (stack collision avoidance)
- Backend without healthcheck (bring-your-own / no HTTP probe)
- Backend without manifest (standalone base router)

Spec / Issues: https://github.com/flisk-sh/flisk-cli/issues/2410, https://github.com/flisk-sh/flisk-cli/issues/2412
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

pytestmark = [
    pytest.mark.generator,
    pytest.mark.skipif(shutil.which("tilt") is None, reason="tilt CLI not installed"),
]

REPO_ROOT = Path(__file__).resolve().parents[2]
NETWORKING_DIR = REPO_ROOT / "runtime" / "engine" / "topologies" / "platform" / "docker" / "networking"
RESULT_MARKER = "Error in fail: RESULT"


def parse_traefik_labels(labels_text: str) -> dict[str, str]:
    """Parse Compose YAML label lines into a key-value dictionary."""
    labels = {}
    for line in labels_text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith('- "') and line.endswith('"'):
            content = line[3:-1]
        elif line.startswith("- '") and line.endswith("'"):
            content = line[3:-1]
        elif line.startswith("- "):
            content = line[2:]
        else:
            continue
        if "=" in content:
            k, v = content.split("=", 1)
            labels[k] = v
    return labels


def run_traefik_labels(tmp_path: Path, project_name: str, tiltfile_body: str) -> dict[str, str]:
    """Evaluate `tiltfile_body` under project `project_name` and return the parsed label map."""
    project_root = tmp_path / project_name
    (project_root / ".flisk").mkdir(parents=True, exist_ok=True)
    (project_root / ".flisk" / "project.json").write_text(json.dumps({"project": {"name": project_name}}))
    tiltfile = project_root / "Tiltfile"
    tiltfile.write_text(
        tiltfile_body.replace("@NETWORKING", str(NETWORKING_DIR))
        + "\nfail('RESULT' + encode_json(r))\n"
    )
    proc = subprocess.run(
        ["tilt", "alpha", "tiltfile-result", "-f", str(tiltfile)],
        capture_output=True,
        text=True,
        timeout=180,
        cwd=project_root,
        env={**os.environ, "FLISK_PROJECT_ROOT": str(project_root)},
    )
    output = proc.stdout + proc.stderr
    assert RESULT_MARKER in output, output[-3000:]
    raw_labels = json.loads(output.split(RESULT_MARKER, 1)[1].strip())["labels"]
    return parse_traefik_labels(raw_labels)


def test_backend_traefik_labels_without_explicit_route(tmp_path):
    """A standard backend without explicit traefik route gets default stack and project routers."""
    body = """
load('@NETWORKING/traefik.star', 'get_backend_traefik_labels')

manifest = {'appType': 'backend', 'stack': 'orders', 'port': 4000}
l = get_backend_traefik_labels(
    'orders-api',
    'orders.backend.testproj.local',
    '/api/v1/orders-management',
    'orders-api',
    4000,
    '/health',
    manifest=manifest,
)
r = {'labels': l}
"""
    labels = run_traefik_labels(tmp_path, "testproj", body)

    expected = {
        "traefik.enable": "true",
        "flisk.project": "testproj",
        "traefik.http.routers.testproj-orders-api.rule": "Host(`orders.backend.testproj.local`) || (Path(`/api/v1/orders-management`) || PathPrefix(`/api/v1/orders-management/`))",
        "traefik.http.routers.testproj-orders-api.entrypoints": "web",
        "traefik.http.routers.testproj-orders-api.service": "testproj-orders-api",
        "traefik.http.routers.testproj-orders-api.priority": "80",
        "traefik.http.routers.testproj-orders-api.middlewares": "testproj-orders-api-strip-prefix",
        "traefik.http.middlewares.testproj-orders-api-strip-prefix.stripprefix.prefixes": "/api/v1/orders-management",
        "traefik.http.services.testproj-orders-api.loadbalancer.server.port": "4000",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.path": "/health",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.interval": "10s",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.timeout": "5s",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.followredirects": "false",
        "traefik.docker.network": "testproj_traefik-public",
        "traefik.http.routers.testproj-orders-api-project.rule": "Host(`api.testproj.localhost`) && (Path(`/api/orders`) || PathPrefix(`/api/orders/`))",
        "traefik.http.routers.testproj-orders-api-project.entrypoints": "web",
        "traefik.http.routers.testproj-orders-api-project.service": "testproj-orders-api",
        "traefik.http.routers.testproj-orders-api-project.middlewares": "testproj-orders-api-strip-prefix-project",
        "traefik.http.middlewares.testproj-orders-api-strip-prefix-project.stripprefix.prefixes": "/api/orders",
        "traefik.http.routers.testproj-orders-api-project.priority": "111",
        "traefik.http.routers.testproj-orders-api-management.rule": "Host(`api.testproj.localhost`) && (Path(`/api/orders-management`) || PathPrefix(`/api/orders-management/`))",
        "traefik.http.routers.testproj-orders-api-management.entrypoints": "web",
        "traefik.http.routers.testproj-orders-api-management.service": "testproj-orders-api",
        "traefik.http.routers.testproj-orders-api-management.middlewares": "testproj-orders-api-strip-prefix-management",
        "traefik.http.middlewares.testproj-orders-api-strip-prefix-management.stripprefix.prefixes": "/api/orders-management",
        "traefik.http.routers.testproj-orders-api-management.priority": "121",
    }
    assert labels == expected


def test_backend_traefik_labels_with_explicit_route(tmp_path):
    """A backend with explicit manifest traefik config uses that route for its router."""
    body = """
load('@NETWORKING/traefik.star', 'get_backend_traefik_labels')

manifest = {
    'appType': 'backend',
    'stack': 'orders',
    'port': 4000,
    'traefik': {'host': 'custom.orders.local', 'pathPrefix': '/custom/orders'},
}
l = get_backend_traefik_labels(
    'orders-api',
    'custom.orders.local',
    '/custom/orders',
    'orders-api',
    4000,
    '/health',
    manifest=manifest,
)
r = {'labels': l}
"""
    labels = run_traefik_labels(tmp_path, "testproj", body)

    expected = {
        "traefik.enable": "true",
        "flisk.project": "testproj",
        "traefik.http.routers.testproj-orders-api.rule": "Host(`custom.orders.local`) || (Path(`/custom/orders`) || PathPrefix(`/custom/orders/`))",
        "traefik.http.routers.testproj-orders-api.entrypoints": "web",
        "traefik.http.routers.testproj-orders-api.service": "testproj-orders-api",
        "traefik.http.routers.testproj-orders-api.priority": "59",
        "traefik.http.routers.testproj-orders-api.middlewares": "testproj-orders-api-strip-prefix",
        "traefik.http.middlewares.testproj-orders-api-strip-prefix.stripprefix.prefixes": "/custom/orders",
        "traefik.http.services.testproj-orders-api.loadbalancer.server.port": "4000",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.path": "/health",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.interval": "10s",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.timeout": "5s",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.followredirects": "false",
        "traefik.docker.network": "testproj_traefik-public",
        "traefik.http.routers.testproj-orders-api-project.rule": "Host(`api.testproj.localhost`) && (Path(`/api/orders`) || PathPrefix(`/api/orders/`))",
        "traefik.http.routers.testproj-orders-api-project.entrypoints": "web",
        "traefik.http.routers.testproj-orders-api-project.service": "testproj-orders-api",
        "traefik.http.routers.testproj-orders-api-project.middlewares": "testproj-orders-api-strip-prefix-project",
        "traefik.http.middlewares.testproj-orders-api-strip-prefix-project.stripprefix.prefixes": "/api/orders",
        "traefik.http.routers.testproj-orders-api-project.priority": "111",
        "traefik.http.routers.testproj-orders-api-management.rule": "Host(`api.testproj.localhost`) && (Path(`/api/orders-management`) || PathPrefix(`/api/orders-management/`))",
        "traefik.http.routers.testproj-orders-api-management.entrypoints": "web",
        "traefik.http.routers.testproj-orders-api-management.service": "testproj-orders-api",
        "traefik.http.routers.testproj-orders-api-management.middlewares": "testproj-orders-api-strip-prefix-management",
        "traefik.http.middlewares.testproj-orders-api-strip-prefix-management.stripprefix.prefixes": "/api/orders-management",
        "traefik.http.routers.testproj-orders-api-management.priority": "121",
    }
    assert labels == expected


def test_shared_stack_backend_without_explicit_route_drops_stack_router(tmp_path):
    """When a stack is shared, a backend without an explicit route drops the stack router to avoid collisions."""
    body = """
load('@NETWORKING/traefik.star', 'get_backend_traefik_labels')

manifest = {
    'appType': 'backend',
    'stack': 'orders',
    'port': 4000,
    '_stackBackendCount': 2,
}
l = get_backend_traefik_labels(
    'orders-api',
    'orders.backend.testproj.local',
    '/api/v1/orders-management',
    'orders-api',
    4000,
    '/health',
    manifest=manifest,
)
r = {'labels': l}
"""
    labels = run_traefik_labels(tmp_path, "testproj", body)

    expected = {
        "traefik.enable": "true",
        "flisk.project": "testproj",
        "traefik.http.services.testproj-orders-api.loadbalancer.server.port": "4000",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.path": "/health",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.interval": "10s",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.timeout": "5s",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.followredirects": "false",
        "traefik.docker.network": "testproj_traefik-public",
        "traefik.http.routers.testproj-orders-api-project.rule": "Host(`api.testproj.localhost`) && (Path(`/api/orders`) || PathPrefix(`/api/orders/`))",
        "traefik.http.routers.testproj-orders-api-project.entrypoints": "web",
        "traefik.http.routers.testproj-orders-api-project.service": "testproj-orders-api",
        "traefik.http.routers.testproj-orders-api-project.middlewares": "testproj-orders-api-strip-prefix-project",
        "traefik.http.middlewares.testproj-orders-api-strip-prefix-project.stripprefix.prefixes": "/api/orders",
        "traefik.http.routers.testproj-orders-api-project.priority": "111",
    }
    assert labels == expected
    # Stack-level router and management router must NOT be present
    assert "traefik.http.routers.testproj-orders-api.rule" not in labels
    assert "traefik.http.routers.testproj-orders-api-management.rule" not in labels


def test_shared_stack_backend_with_explicit_route_retains_explicit_router(tmp_path):
    """In a shared stack, a backend that specifies an explicit route keeps its own router with that rule."""
    body = """
load('@NETWORKING/traefik.star', 'get_backend_traefik_labels')

manifest = {
    'appType': 'backend',
    'stack': 'orders',
    'port': 4000,
    '_stackBackendCount': 2,
    'traefik': {'host': 'custom.orders.local', 'pathPrefix': '/custom/orders'},
}
l = get_backend_traefik_labels(
    'orders-api',
    'orders.backend.testproj.local',
    '/api/v1/orders-management',
    'orders-api',
    4000,
    '/health',
    manifest=manifest,
)
r = {'labels': l}
"""
    labels = run_traefik_labels(tmp_path, "testproj", body)

    expected = {
        "traefik.enable": "true",
        "flisk.project": "testproj",
        "traefik.http.routers.testproj-orders-api.rule": "Host(`custom.orders.local`) || (Path(`/custom/orders`) || PathPrefix(`/custom/orders/`))",
        "traefik.http.routers.testproj-orders-api.entrypoints": "web",
        "traefik.http.routers.testproj-orders-api.service": "testproj-orders-api",
        "traefik.http.routers.testproj-orders-api.priority": "59",
        "traefik.http.routers.testproj-orders-api.middlewares": "testproj-orders-api-strip-prefix",
        "traefik.http.middlewares.testproj-orders-api-strip-prefix.stripprefix.prefixes": "/api/v1/orders-management",
        "traefik.http.services.testproj-orders-api.loadbalancer.server.port": "4000",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.path": "/health",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.interval": "10s",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.timeout": "5s",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.followredirects": "false",
        "traefik.docker.network": "testproj_traefik-public",
        "traefik.http.routers.testproj-orders-api-project.rule": "Host(`api.testproj.localhost`) && (Path(`/api/orders`) || PathPrefix(`/api/orders/`))",
        "traefik.http.routers.testproj-orders-api-project.entrypoints": "web",
        "traefik.http.routers.testproj-orders-api-project.service": "testproj-orders-api",
        "traefik.http.routers.testproj-orders-api-project.middlewares": "testproj-orders-api-strip-prefix-project",
        "traefik.http.middlewares.testproj-orders-api-strip-prefix-project.stripprefix.prefixes": "/api/orders",
        "traefik.http.routers.testproj-orders-api-project.priority": "111",
    }
    assert labels == expected
    # The router rule matches the explicit route
    assert labels["traefik.http.routers.testproj-orders-api.rule"] == "Host(`custom.orders.local`) || (Path(`/custom/orders`) || PathPrefix(`/custom/orders/`))"


def test_shared_stack_backend_with_its_own_host_keeps_every_path(tmp_path):
    """A host only one backend uses cannot collide, so `/`, `/health` and every other path on it stay routed."""
    body = """
load('@NETWORKING/traefik.star', 'get_backend_traefik_labels')

l = ''
for name, path in [('orders-api', '/api/orders'), ('payments-api', '/api/payments')]:
    host = name + '.example.com'
    manifest = {
        'appType': 'backend',
        'appName': name,
        'stack': 'shop',
        'port': 4000,
        '_stackBackendCount': 2,
        '_traefikHostCount': 1,
        'traefik': {'host': host},
    }
    l += get_backend_traefik_labels(name, host, path, name, 4000, '/health', manifest=manifest)
r = {'labels': l}
"""
    labels = run_traefik_labels(tmp_path, "testproj", body)

    assert labels["traefik.http.routers.testproj-orders-api.rule"] == "Host(`orders-api.example.com`)"
    assert labels["traefik.http.routers.testproj-payments-api.rule"] == "Host(`payments-api.example.com`)"


def test_shared_stack_explicit_host_only_routes_by_resource_path(tmp_path):
    """Two backends that share one explicit host and set no path get distinct path-scoped rules."""
    body = """
load('@NETWORKING/traefik.star', 'get_backend_traefik_labels')

l = ''
for name, path in [('orders-api', '/api/orders'), ('payments-api', '/api/payments')]:
    manifest = {
        'appType': 'backend',
        'appName': name,
        'stack': 'shop',
        'port': 4000,
        '_stackBackendCount': 2,
        '_traefikHostCount': 2,
        'traefik': {'host': 'api.example.com'},
    }
    l += get_backend_traefik_labels(
        name,
        'shop.backend.testproj.local',
        path,
        name,
        4000,
        '/health',
        manifest=manifest,
    )
r = {'labels': l}
"""
    labels = run_traefik_labels(tmp_path, "testproj", body)

    orders_rule = labels["traefik.http.routers.testproj-orders-api.rule"]
    payments_rule = labels["traefik.http.routers.testproj-payments-api.rule"]
    assert orders_rule != payments_rule
    assert orders_rule == "Host(`api.example.com`) && (Path(`/api/orders`) || PathPrefix(`/api/orders/`))"
    assert payments_rule == "Host(`api.example.com`) && (Path(`/api/payments`) || PathPrefix(`/api/payments/`))"
    assert labels["traefik.http.middlewares.testproj-orders-api-strip-prefix.stripprefix.prefixes"] == "/api/orders"
    assert labels["traefik.http.middlewares.testproj-payments-api-strip-prefix.stripprefix.prefixes"] == "/api/payments"


def test_shared_stack_backend_with_empty_explicit_route_uses_fallback(tmp_path):
    """An empty explicit route falls back to no shared-stack router."""
    body = """
load('@NETWORKING/traefik.star', 'get_backend_traefik_labels')

manifest = {
    'appType': 'backend',
    'stack': 'orders',
    'port': 4000,
    '_stackBackendCount': 2,
    'traefik': {'host': '', 'pathPrefix': ''},
}
l = get_backend_traefik_labels(
    'orders-api',
    'orders.backend.testproj.local',
    '/api/v1/orders-management',
    'orders-api',
    4000,
    '/health',
    manifest=manifest,
)
r = {'labels': l}
"""
    labels = run_traefik_labels(tmp_path, "testproj", body)

    assert "traefik.http.routers.testproj-orders-api.rule" not in labels
    assert "traefik.http.routers.testproj-orders-api-management.rule" not in labels
    assert labels["traefik.http.routers.testproj-orders-api-project.rule"] == (
        "Host(`api.testproj.localhost`) && (Path(`/api/orders`) || PathPrefix(`/api/orders/`))"
    )


def test_backend_traefik_labels_without_health_path(tmp_path):
    """When health_path is None or empty, healthcheck labels are omitted."""
    body = """
load('@NETWORKING/traefik.star', 'get_backend_traefik_labels')

manifest = {'appType': 'backend', 'stack': 'orders', 'port': 4000}
l = get_backend_traefik_labels(
    'orders-api',
    'orders.backend.testproj.local',
    '/api/v1/orders-management',
    'orders-api',
    4000,
    None,
    manifest=manifest,
)
r = {'labels': l}
"""
    labels = run_traefik_labels(tmp_path, "testproj", body)

    assert "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.path" not in labels
    assert "traefik.http.services.testproj-orders-api.loadbalancer.server.port" in labels
    assert labels["traefik.http.services.testproj-orders-api.loadbalancer.server.port"] == "4000"


def test_backend_traefik_labels_without_manifest(tmp_path):
    """When manifest is None, only base router, port, healthcheck and network labels are generated."""
    body = """
load('@NETWORKING/traefik.star', 'get_backend_traefik_labels')

l = get_backend_traefik_labels(
    'orders-api',
    'orders.backend.testproj.local',
    '/api/orders',
    'orders-api',
    4000,
    '/health',
    manifest=None,
)
r = {'labels': l}
"""
    labels = run_traefik_labels(tmp_path, "testproj", body)

    expected = {
        "traefik.enable": "true",
        "flisk.project": "testproj",
        "traefik.http.routers.testproj-orders-api.rule": "Host(`orders.backend.testproj.local`) || (Path(`/api/orders`) || PathPrefix(`/api/orders/`))",
        "traefik.http.routers.testproj-orders-api.entrypoints": "web",
        "traefik.http.routers.testproj-orders-api.service": "testproj-orders-api",
        "traefik.http.routers.testproj-orders-api.priority": "66",
        "traefik.http.routers.testproj-orders-api.middlewares": "testproj-orders-api-strip-prefix",
        "traefik.http.middlewares.testproj-orders-api-strip-prefix.stripprefix.prefixes": "/api/orders",
        "traefik.http.services.testproj-orders-api.loadbalancer.server.port": "4000",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.path": "/health",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.interval": "10s",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.timeout": "5s",
        "traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.followredirects": "false",
        "traefik.docker.network": "testproj_traefik-public",
    }
    assert labels == expected
    # Project-level and management routers are only created when manifest is provided
    assert "traefik.http.routers.testproj-orders-api-project.rule" not in labels
    assert "traefik.http.routers.testproj-orders-api-management.rule" not in labels


def test_shared_stack_backend_with_explicit_path_prefix_retains_only_explicit_rule(tmp_path):
    """Scenario B (#2412): Shared stack with explicit pathPrefix retains only that rule, no implicit host/path."""
    body = """
load('@NETWORKING/traefik.star', 'get_backend_traefik_labels')

manifest = {
    'appType': 'backend',
    'stack': 'orders',
    'port': 4000,
    '_stackBackendCount': 2,
    'traefik': {'pathPrefix': '/custom/orders'},
}
l = get_backend_traefik_labels(
    'orders-api',
    'orders.backend.testproj.local',
    '/api/v1/orders-management',
    'orders-api',
    4000,
    '/health',
    manifest=manifest,
)
r = {'labels': l}
"""
    labels = run_traefik_labels(tmp_path, "testproj", body)

    # Router rule contains ONLY the explicit path prefix, never the shared stack host or path
    assert labels["traefik.http.routers.testproj-orders-api.rule"] == "(Path(`/custom/orders`) || PathPrefix(`/custom/orders/`))"
    assert "orders.backend.testproj.local" not in labels["traefik.http.routers.testproj-orders-api.rule"]
    assert "/api/v1/orders-management" not in labels["traefik.http.routers.testproj-orders-api.rule"]
    assert labels["traefik.http.routers.testproj-orders-api.service"] == "testproj-orders-api"
    assert labels["traefik.http.routers.testproj-orders-api.entrypoints"] == "web"

    # Expected service labels remain correct
    assert labels["traefik.http.services.testproj-orders-api.loadbalancer.server.port"] == "4000"
    assert labels["traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.path"] == "/health"
    assert labels["traefik.docker.network"] == "testproj_traefik-public"

    # Project router remains present
    assert labels["traefik.http.routers.testproj-orders-api-project.rule"] == (
        "Host(`api.testproj.localhost`) && (Path(`/api/orders`) || PathPrefix(`/api/orders/`))"
    )

    # Management router is omitted because stack is shared
    assert "traefik.http.routers.testproj-orders-api-management.rule" not in labels


@pytest.mark.parametrize("stack_backend_count", [None, 1])
def test_normal_non_shared_stack_backend_variants_emit_stack_router(tmp_path, stack_backend_count):
    """Scenario C (#2412): When _stackBackendCount is missing or 1, normal stack router and service labels are emitted."""
    count_field = f"'_stackBackendCount': {stack_backend_count}," if stack_backend_count is not None else ""
    body = f"""
load('@NETWORKING/traefik.star', 'get_backend_traefik_labels')

manifest = {{
    'appType': 'backend',
    'stack': 'orders',
    'port': 4000,
    {count_field}
}}
l = get_backend_traefik_labels(
    'orders-api',
    'orders.backend.testproj.local',
    '/api/v1/orders-management',
    'orders-api',
    4000,
    '/health',
    manifest=manifest,
)
r = {{'labels': l}}
"""
    labels = run_traefik_labels(tmp_path, "testproj", body)

    # Normal stack router rule is emitted with both stack host and path
    assert labels["traefik.http.routers.testproj-orders-api.rule"] == (
        "Host(`orders.backend.testproj.local`) || (Path(`/api/v1/orders-management`) || PathPrefix(`/api/v1/orders-management/`))"
    )
    assert labels["traefik.http.routers.testproj-orders-api.service"] == "testproj-orders-api"
    assert labels["traefik.http.services.testproj-orders-api.loadbalancer.server.port"] == "4000"
    assert labels["traefik.http.services.testproj-orders-api.loadbalancer.healthcheck.path"] == "/health"
    assert labels["traefik.docker.network"] == "testproj_traefik-public"
    assert labels["traefik.http.routers.testproj-orders-api-project.rule"] == (
        "Host(`api.testproj.localhost`) && (Path(`/api/orders`) || PathPrefix(`/api/orders/`))"
    )
    assert labels["traefik.http.routers.testproj-orders-api-management.rule"] == (
        "Host(`api.testproj.localhost`) && (Path(`/api/orders-management`) || PathPrefix(`/api/orders-management/`))"
    )


def test_every_middleware_a_backend_defines_is_used_by_one_of_its_routers(tmp_path):
    """A middleware no router names does nothing. The old `-redirect` middleware was one: no router used it, and its regex was
    wrapped in rule backticks, so it could not have matched a path anyway (old `/orders-management/api/v1/...` URLs got 404)."""
    body = """
load('@NETWORKING/traefik.star', 'get_backend_traefik_labels')

manifest = {'appType': 'backend', 'stack': 'orders', 'port': 4000}
l = get_backend_traefik_labels(
    'orders-api',
    'orders.backend.testproj.local',
    '/api/orders',
    'orders-api',
    4000,
    '/health',
    manifest=manifest,
)
r = {'labels': l}
"""
    labels = run_traefik_labels(tmp_path, "testproj", body)

    defined = {key.split(".")[3] for key in labels if key.startswith("traefik.http.middlewares.")}
    used = {
        name
        for key, value in labels.items()
        if key.startswith("traefik.http.routers.") and key.endswith(".middlewares")
        for name in value.split(",")
    }
    assert defined, labels
    assert defined <= used, sorted(defined - used)

@pytest.mark.parametrize("app_type", ["backend", "bring-your-own"])
@pytest.mark.parametrize("resource_name", ["orders-api", "orders"])
@pytest.mark.parametrize("stack_count", [1, 2])
@pytest.mark.parametrize("api_path", [None, "/v2/orders"])
def test_replicas_keep_logical_service_api_path(
    tmp_path, app_type, resource_name, stack_count, api_path
):
    """Each replica must still advertise the printed URL without the primary."""
    manifest = {
        "appType": app_type,
        "appName": resource_name,
        "stack": "orders",
        "port": 4000,
        "replicas": 3,
        "_stackBackendCount": stack_count,
    }
    if api_path:
        manifest["apiPath"] = api_path
    body = """
load('@NETWORKING/traefik.star', 'get_backend_traefik_labels')
manifest = decode_json(%r)
l = get_backend_traefik_labels(
    %r, 'orders.backend.testproj.local', '/api/orders',
    %r, 4000, '/health', manifest=manifest,
)
r = {'labels': l}
""" % (json.dumps(manifest), resource_name + "-1", resource_name)
    labels = run_traefik_labels(tmp_path, "testproj", body)
    router = "testproj-" + resource_name + "-1"
    service = "testproj-" + resource_name
    path = api_path or "/api/orders"
    assert labels[f"traefik.http.routers.{router}-project.rule"] == (
        f"Host(`api.testproj.localhost`) && (Path(`{path}`) || PathPrefix(`{path}/`))"
    )
    assert labels[f"traefik.http.routers.{router}-project.service"] == service
    assert labels[f"traefik.http.routers.{router}-project.priority"] == str(100 + len(path))
    assert labels[
        f"traefik.http.middlewares.{router}-strip-prefix-project.stripprefix.prefixes"
    ] == path
    if app_type == "bring-your-own":
        assert f"Path(`{path}`)" in labels[f"traefik.http.routers.{router}-slash.rule"]
        assert labels[f"traefik.http.routers.{router}-slash.service"] == service
