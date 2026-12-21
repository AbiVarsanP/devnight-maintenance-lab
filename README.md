# DevNight Maintenance Lab

A controlled TypeScript application used to evaluate autonomous software maintenance workflows.

## Goals

- Exercise safe repository inspection and maintenance.
- Validate changes with automated unit and HTTP integration tests.
- Verify TypeScript correctness and production builds.
- Evaluate SonarQube quality-gate integration.
- Keep all automated changes isolated for human review.

## Technology

- Node.js 22
- TypeScript
- Express
- Vitest
- Supertest
- GitHub Actions
- SonarQube Cloud

## Local setup

```bash
npm ci
npm run typecheck
npm test
npm run build
npm start
```
