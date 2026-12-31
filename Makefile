.DEFAULT_GOAL := help
.PHONY: help dev build build-pages start test lint typecheck font-append font-append-dry font-sync font-test font-update sim

##@ gravit

help: ## this help
	@awk 'BEGIN {FS = ":.*##"} \
	/^##@/ {printf "\n%s\n", substr($$0, 5)} \
	/^[a-zA-Z0-9_-]+:.*##/ {printf " %-12s -%s\n", $$1, $$2}' $(MAKEFILE_LIST)
	@printf "\n"

dev: ## start vite dev server
	npm run dev

build: ## build client bundle to dist/
	npm run build:client

build-pages: ## build static github pages bundle (with assets/ & docs/) to dist/
	npm run build:pages

start: ## start local server (http://localhost:3100)
	npm start

test: ## run unit tests
	npm test

lint: ## run eslint and prettier check
	npm run lint

typecheck: ## run typescript typecheck
	npm run typecheck

##@ font

font-append-dry: ## dry-run append icon glyphs from scripts/font/export.ttf
	node scripts/font/append-icon-font.mjs scripts/font/export.ttf --dry-run

font-append: ## append icon glyphs from scripts/font/export.ttf
	node scripts/font/append-icon-font.mjs scripts/font/export.ttf

font-sync: ## refresh opentype font test fixtures
	node scripts/font/sync-font-fixtures.mjs

font-test: ## run opentype font tests
	node ./node_modules/vitest/vitest.mjs run src/engine/text/opentype/opentype.test.ts src/engine/text/opentype/tables/font-tables.test.ts src/engine/text/fonts/open-type-font.test.ts

font-update: font-append font-sync font-test ## append export.ttf, sync fixtures, and run font tests

##@ ghpages

sim: ## simulate ghpages http://localhost:8080/gravit/
	docker run --rm -p 8080:80 -v "$(CURDIR)/dist:/usr/share/nginx/html/gravit:ro" nginx:alpine

