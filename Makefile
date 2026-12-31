.DEFAULT_GOAL := help
.PHONY: help dev build start test lint typecheck

##@ gravit

help: ## this help
	@awk 'BEGIN {FS = ":.*##"} \
	/^##@/ {printf "\n%s\n", substr($$0, 5)} \
	/^[a-zA-Z0-9_-]+:.*##/ {printf " %-10s -%s\n", $$1, $$2}' $(MAKEFILE_LIST)
	@printf "\n"

dev: ## start vite dev server
	npm run dev

build: ## build client bundle to dist/
	npm run build:client

start: ## start local server (http://localhost:3100)
	npm start

test: ## run unit tests
	npm test

lint: ## run eslint and prettier check
	npm run lint

typecheck: ## run typescript typecheck
	npm run typecheck
