# Copyright (c) 2026 Flisk Landscape contributors
# SPDX-License-Identifier: MIT
"""
Runtime container footprint: single Bun process, cheap healthchecks, lean golden images.

Executes the real Starlark generators through Tilt's interpreter
(`tilt alpha tiltfile-result`) instead of inspecting source text.
Spec: openspec/changes/optimize-runtime-docker-layers/specs/runtime-container-footprint/spec.md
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

DOCKER_DIR = Path(__file__).resolve().parents[2] / "runtime" / "engine" / "topologies" / "platform" / "docker"
RESULT_MARKER = "Error in fail: RESULT"


def run_starlark(tmp_path: Path, body: str, env: dict | None = None) -> dict:
    """Run `body` in a Tiltfile; `body` must assign a dict to `r`. `@DOCKER` is the engine docker dir."""
    tiltfile = tmp_path / "Tiltfile"
    tiltfile.write_text(
        f"HERE = '{tmp_path}'\n"
        + body.replace("@DOCKER", str(DOCKER_DIR))
        + "\nfail('RESULT' + encode_json(r))\n"
    )
    proc = subprocess.run(
        ["tilt", "alpha", "tiltfile-result", "-f", str(tiltfile)],
        capture_output=True,
        text=True,
        env={**os.environ, **(env or {})},
        timeout=180,
    )
    output = proc.stdout + proc.stderr
    assert RESULT_MARKER in output, output[-3000:]
    return json.loads(output.split(RESULT_MARKER, 1)[1].strip())


def write_service(tmp_path: Path, name: str, start_script: str | None) -> None:
    service_dir = tmp_path / name
    service_dir.mkdir()
    scripts = {} if start_script is None else {"start": start_script}
    (service_dir / "package.json").write_text(json.dumps({"name": name, "scripts": scripts}))


def cmd_lines(dockerfile: str) -> list[str]:
    return [line for line in dockerfile.splitlines() if line.startswith("CMD ")]


def healthcheck_lines(dockerfile: str) -> list[str]:
    return [line for line in dockerfile.splitlines() if line.startswith("HEALTHCHECK")]


@pytest.mark.parametrize(
    ("start_script", "expected_cmd"),
    [
        ("bun run dist/index.js", 'CMD ["bun", "dist/index.js"]'),
        ("bun dist/index.js", 'CMD ["bun", "dist/index.js"]'),
        ("bun run dist/index.js --port 4000", 'CMD ["bun", "run", "start"]'),
        ("NODE_ENV=x bun run dist/index.js", 'CMD ["bun", "run", "start"]'),
        ("tsc && bun dist/index.js", 'CMD ["bun", "run", "start"]'),
        ("bun run serve", 'CMD ["bun", "run", "start"]'),
        (None, 'CMD ["bun", "run", "start"]'),
    ],
)
def test_backend_cmd_follows_start_script(tmp_path, start_script, expected_cmd):
    write_service(tmp_path, "svc", start_script)
    r = run_starlark(
        tmp_path,
        "load('@DOCKER/layers/l4_runtime_layers.star', 'L4_generate_backend_runtime')\n"
        "r = {\n"
        "  'plain': L4_generate_backend_runtime(HERE + '/svc'),\n"
        "  'infisical': L4_generate_backend_runtime(HERE + '/svc', use_infisical=True, resource_name='svc'),\n"
        "}\n",
    )
    assert cmd_lines(r["plain"]) == [expected_cmd]
    assert cmd_lines(r["infisical"]) == [expected_cmd]
    assert 'ENTRYPOINT ["/entrypoint.sh"]' in r["infisical"]


def test_explicit_cmd_override_is_kept(tmp_path):
    write_service(tmp_path, "svc", "bun run dist/index.js")
    r = run_starlark(
        tmp_path,
        "load('@DOCKER/layers/l4_runtime_layers.star', 'L4_generate_backend_runtime')\n"
        "r = {'df': L4_generate_backend_runtime(HERE + '/svc', cmd='bun run start:prod')}\n",
    )
    assert cmd_lines(r["df"]) == ['CMD ["bun", "run", "start:prod"]']


def test_hugo_installed_only_for_services_declaring_it(tmp_path):
    write_service(tmp_path, "svc", "bun run dist/index.js")
    r = run_starlark(
        tmp_path,
        "load('@DOCKER/layers/l4_runtime_layers.star', 'L4_generate_backend_runtime')\n"
        "r = {\n"
        "  'with': L4_generate_backend_runtime(HERE + '/svc', manifest={'featuresEnabled': ['hugo']}),\n"
        "  'without': L4_generate_backend_runtime(HERE + '/svc', manifest={'featuresEnabled': []}),\n"
        "}\n",
    )
    assert "apk add --no-cache hugo" in r["with"]
    assert "apk add --no-cache hugo" not in r["without"]


def test_golden_dockerfile_is_lean_and_uses_shared_healthcheck(tmp_path):
    r = run_starlark(
        tmp_path,
        "load('@DOCKER/build/golden_image_dockerfile.star', 'generate_golden_dockerfile')\n"
        "r = {'df': generate_golden_dockerfile()}\n",
    )
    df = r["df"]
    backend_bun_stage = df.split("AS l4_backend_bun", 1)[1].split("\nFROM ", 1)[0]
    migrator_stage = df.split("AS l4_migrator_golden", 1)[1].split("\nFROM ", 1)[0]

    assert "apk add --no-cache hugo" not in backend_bun_stage
    assert "HEALTHCHECK NONE" in migrator_stage

    checks = healthcheck_lines(df)
    assert checks, "golden Dockerfile has no HEALTHCHECK instructions"
    for line in checks:
        assert "bunx" not in line and "npx" not in line, line
        if line != "HEALTHCHECK NONE":
            assert "--interval=30s --start-interval=0.5s" in line, line


def test_compose_entries_use_init_and_shared_healthcheck(tmp_path):
    r = run_starlark(
        tmp_path,
        "load('@DOCKER/compose/compose.star', 'generate_backend_compose_entry', 'generate_frontend_compose')\n"
        "r = {\n"
        "  'backend': generate_backend_compose_entry('services/finance', 'finance', {'name': 'cash-api'},"
        " {'stack': 'finance', 'port': 4018, 'appType': 'backend'}),\n"
        "  'frontend': generate_frontend_compose('services/finance', 'finance', {'name': 'dash-app'},"
        " {'stack': 'finance', 'port': 3010, 'appType': 'frontend'}),\n"
        "}\n",
    )
    for kind in ("backend", "frontend"):
        entry = r[kind]
        assert "init: true" in entry, kind
        assert "interval: 30s" in entry, kind
        assert "start_interval: 0.5s" in entry, kind
        assert "interval: 10s" not in entry, kind


def test_healthcheck_interval_is_configurable(tmp_path):
    r = run_starlark(
        tmp_path,
        "load('@DOCKER/config/healthcheck.star', 'dockerfile_healthcheck_flags', 'compose_healthcheck_timing')\n"
        "r = {'flags': dockerfile_healthcheck_flags(), 'timing': compose_healthcheck_timing()}\n",
        env={"FLISK_HEALTHCHECK_INTERVAL_SECONDS": "15"},
    )
    assert "--interval=15s" in r["flags"]
    assert "interval: 15s" in r["timing"]


def _start_interval_flags(tmp_path, value):
    r = run_starlark(
        tmp_path,
        "load('@DOCKER/config/healthcheck.star', 'dockerfile_healthcheck_flags', 'compose_healthcheck_timing')\n"
        "r = {'flags': dockerfile_healthcheck_flags(), 'timing': compose_healthcheck_timing()}\n",
        env={"FLISK_HEALTHCHECK_START_INTERVAL_SECONDS": value},
    )
    return r["flags"], r["timing"]


def test_healthcheck_start_interval_takes_decimals(tmp_path):
    flags, timing = _start_interval_flags(tmp_path, "0.25")
    assert "--start-interval=0.25s" in flags
    assert "start_interval: 0.25s" in timing


def test_healthcheck_start_interval_whole_seconds_still_work(tmp_path):
    flags, timing = _start_interval_flags(tmp_path, "3")
    assert "--start-interval=3s" in flags
    assert "start_interval: 3s" in timing


def test_healthcheck_start_interval_ignores_bad_values(tmp_path):
    for bad in ("0", "-1", "abc", "1.2.3", ".5", "2."):
        flags, _ = _start_interval_flags(tmp_path, bad)
        assert "--start-interval=0.5s" in flags, bad


def test_infisical_credentials_are_not_in_the_image(tmp_path):
    """The container gets them when it starts; an ENV line would keep them in the image metadata (SonarCloud docker:S6472)."""
    write_service(tmp_path, "svc", "bun run dist/index.js")
    r = run_starlark(
        tmp_path,
        "load('@DOCKER/layers/l4_runtime_layers.star', 'L4_generate_backend_runtime')\n"
        "load('@DOCKER/layers/infisical/infisical_docker.star', 'InfisicalDocker')\n"
        "r = {\n"
        "  'df': L4_generate_backend_runtime(HERE + '/svc', use_infisical=True, resource_name='svc'),\n"
        "  'no_entrypoint': InfisicalDocker.runtime_setup('svc', use_entrypoint=False),\n"
        "  'compose': InfisicalDocker.generate_compose_env('svc'),\n"
        "}\n",
    )
    credentials = ("INFISICAL_TOKEN", "INFISICAL_CLIENT_ID", "INFISICAL_CLIENT_SECRET")
    for name in credentials:
        assert name not in r["df"], name
        assert name not in r["no_entrypoint"], name
        assert r["compose"][name] == "${" + name + ":-}", name
    # The settings that are not credentials stay, so the entrypoint still knows where to read the secrets.
    for name in ("INFISICAL_SECRET_PATH", "INFISICAL_API_URL", "INFISICAL_PROJECT_ID", "INFISICAL_ENVIRONMENT"):
        assert f"ENV {name}=" in r["df"], name


@pytest.mark.parametrize("use_golden", [True, False])
def test_nginx_frontend_runs_as_the_nginx_user(tmp_path, use_golden):
    """The last stage has no USER of its own, so the stage it aliases must set one (SonarCloud docker:S6471)."""
    r = run_starlark(
        tmp_path,
        "load('@DOCKER/layers/l4_runtime_layers.star', 'L4_generate_frontend_runtime')\n"
        f"r = {{'df': L4_generate_frontend_runtime('services/web/web-app', use_golden={use_golden})}}\n",
    )
    lines = r["df"].splitlines()
    assert [line for line in lines if line.startswith("USER ")] == ["USER nginx"]
    user = lines.index("USER nginx")
    # Everything that needs root runs before the switch; the server starts after it.
    assert all(index < user for index, line in enumerate(lines) if line.startswith("RUN "))
    assert lines[user + 1].startswith("CMD ")
    setup = next(line for line in lines if "/etc/nginx/nginx.conf" in line)
    assert "pid /tmp/nginx.pid;" in setup
    assert "chown -R nginx:nginx /var/cache/nginx /app" in setup
    # Tilt live update writes changed sources here as the container's user.
    assert "mkdir -p /app/services/web/web-app " in setup
    # Root owns the site and its config, so nginx cannot change what it serves (docker:S6504). The fixed mode lets nginx read
    # them whatever file mode the checkout has.
    copies = [line for line in lines if line.startswith("COPY ")]
    assert [line.split()[1] for line in copies] == ["--chmod=755", "--chmod=644"], copies
    assert not any("--chown" in line for line in copies), copies
    assert "EXPOSE 80" in lines
