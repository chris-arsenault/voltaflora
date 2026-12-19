.PHONY: install dev wasm lint lint-fix format format-check typecheck test reference build browser release ci deploy

FRONTEND := pnpm --dir frontend
CARGO_MANIFEST := --manifest-path backend/Cargo.toml
DSP_MANIFEST := --manifest-path crates/dsp-kernel/Cargo.toml
SOURCES := 'src/**/*.{ts,tsx}' 'tests/**/*.ts' '*.ts' index.html .prettierrc package.json tsconfig.json eslint.config.js

install:
	$(FRONTEND) install --frozen-lockfile

dev:
	$(FRONTEND) dev

wasm:
	scripts/build-wasm.sh

lint:
	@node -e 'const counts = Object.values(require("./frontend/eslint-suppressions.json")).flatMap(Object.values); console.log("ESLint migration baseline contains", counts.reduce((n, entry) => n + entry.count, 0), "outstanding findings")'
	$(FRONTEND) exec eslint .
	cargo clippy $(CARGO_MANIFEST) --release -- -D warnings -W clippy::cognitive_complexity
	cargo clippy $(CARGO_MANIFEST) --all-targets -- -D warnings
	cargo clippy $(DSP_MANIFEST) --all-targets -- -D warnings -W clippy::cognitive_complexity
	RUSTFLAGS="-C target-feature=+simd128" cargo clippy $(DSP_MANIFEST) --target wasm32-unknown-unknown --release -- -D warnings -W clippy::cognitive_complexity
	terraform fmt -recursive -check infrastructure

lint-fix:
	$(FRONTEND) exec eslint . --fix
	terraform fmt -recursive infrastructure

format:
	$(FRONTEND) exec prettier --write $(SOURCES)
	cargo fmt $(CARGO_MANIFEST)
	cargo fmt $(DSP_MANIFEST)
	terraform fmt -recursive infrastructure

format-check:
	$(FRONTEND) exec prettier --check $(SOURCES)
	cargo fmt $(CARGO_MANIFEST) -- --check
	cargo fmt $(DSP_MANIFEST) -- --check
	terraform fmt -recursive -check infrastructure

typecheck:
	$(FRONTEND) exec tsc --noEmit

test:
	$(FRONTEND) exec vitest run --coverage --reporter=default --reporter=junit --outputFile=coverage/junit.xml
	cargo test $(CARGO_MANIFEST)
	cargo test $(DSP_MANIFEST)

# Rewrite public/agent-reference.md after module changes.
reference:
	$(FRONTEND) exec vitest run tests/reference.test.ts -u

build: wasm typecheck
	$(FRONTEND) run build
	cargo build $(CARGO_MANIFEST) --bins

browser:
	$(FRONTEND) run test:browser

release: build
	$(FRONTEND) run test:release

ci: lint format-check test build

deploy:
	scripts/deploy.sh
