#!/bin/bash
# Copyright (c) 2026 Flisk Landscape contributors
# SPDX-License-Identifier: MIT
# Setup script for Flisk CLI development environment

set -e

echo "🚀 Setting up Flisk CLI development environment..."

# Check if pre-commit is installed
if ! command -v pre-commit &> /dev/null; then
    echo "📦 Installing pre-commit..."
    pip install --require-hashes -r "$(dirname "$0")/requirements-pre-commit.txt"
fi

# Install hooks
echo "🔧 Installing pre-commit hooks..."
# pre-commit refuses to install while core.hooksPath is set. Its hooks replace the ones that `bun install` turned on.
if [[ "$(git config --local --get core.hooksPath || true)" = ".githooks" ]]; then
    git config --local --unset core.hooksPath
fi
pre-commit install --hook-type pre-commit --hook-type pre-push

# Run fast tests to verify everything works
echo "🧪 Running fast tests to verify setup..."
if python3 -m pytest -m fast --no-cov -q 2>/dev/null; then
    echo "✅ Fast tests passed!"
else
    echo "⚠️  Some tests may need dependencies, but pre-commit is installed."
fi

echo ""
echo "Setup complete! Pre-commit and pre-push hooks are installed."
echo ""
echo "Usage:"
echo "  git commit        # Runs fast tests automatically"
echo "  git push          # Runs make test-shell automatically"
echo "  make test-fast    # Run fast tests manually"
echo "  make test-generator # Run generator-specific tests"
echo "  pre-commit run --all-files  # Run all hooks manually"
