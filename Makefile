.PHONY: install dev lint lint-fix format format-check typecheck test reference build browser release ci deploy

FRONTEND := pnpm --dir frontend
CARGO_MANIFEST := --manifest-path backend/Cargo.toml
SOURCES := 'src/**/*.{ts,tsx}' 'tests/**/*.ts' '*.ts' index.html market.html .prettierrc package.json tsconfig.json eslint.config.js

install:
	$(FRONTEND) install --frozen-lockfile

dev:
	$(FRONTEND) dev

lint:
	@node -e 'const counts = Object.values(require("./frontend/eslint-suppressions.json")).flatMap(Object.values); console.log("ESLint migration baseline contains", counts.reduce((n, entry) => n + entry.count, 0), "outstanding findings")'
	$(FRONTEND) exec eslint .
	cargo clippy $(CARGO_MANIFEST) --release -- -D warnings -W clippy::cognitive_complexity
	cargo clippy $(CARGO_MANIFEST) --all-targets -- -D warnings
	terraform fmt -recursive -check infrastructure

lint-fix:
	$(FRONTEND) exec eslint . --fix
	terraform fmt -recursive infrastructure

format:
	$(FRONTEND) exec prettier --write $(SOURCES)
	cargo fmt $(CARGO_MANIFEST)
	terraform fmt -recursive infrastructure

format-check:
	$(FRONTEND) exec prettier --check $(SOURCES)
	cargo fmt $(CARGO_MANIFEST) -- --check
	terraform fmt -recursive -check infrastructure

typecheck:
	$(FRONTEND) exec tsc --noEmit

test:
	$(FRONTEND) exec vitest run --coverage --reporter=default --reporter=junit --outputFile=coverage/junit.xml
	cargo test $(CARGO_MANIFEST)

# Rewrite public/agent-reference.md, backend/schema/share-registry.json, and db/migrations/002_official_catalog.sql.
reference:
	UPDATE_OFFICIAL_SQL=1 $(FRONTEND) exec vitest run tests/reference.test.ts tests/officialCatalogSql.test.ts -u

build: typecheck
	$(FRONTEND) run build
	cargo build $(CARGO_MANIFEST) --bins

browser:
	$(FRONTEND) run test:browser

release: build
	$(FRONTEND) run test:release

ci: lint format-check test build

deploy:
	scripts/deploy.sh
