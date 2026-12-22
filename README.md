


<div align="center">

# ⚖️ LEXORA

### **Understand More. Search Faster.**

An AI-powered legal document intelligence workspace built to transform dense legal documents into **clear, structured, searchable knowledge.**

<br/>

[![Status](https://img.shields.io/badge/status-in%20development-B65F2A?style=for-the-badge)]()
[![Frontend](https://img.shields.io/badge/frontend-React-11100F?style=for-the-badge&logo=react&logoColor=61DAFB)]()
[![Backend](https://img.shields.io/badge/backend-Hono-11100F?style=for-the-badge)]()
[![Database](https://img.shields.io/badge/database-Neon%20PostgreSQL-11100F?style=for-the-badge&logo=postgresql&logoColor=white)]()
[![TypeScript](https://img.shields.io/badge/TypeScript-TS-11100F?style=for-the-badge&logo=typescript&logoColor=3178C6)]()

<br/>

> **Legal documents shouldn't be difficult to understand.**
>
> Lexora turns complexity into clarity.

</div>

---

## ◇ What is Lexora?

**Lexora** is an AI-powered legal document intelligence platform designed to help users **read, understand, search, and extract meaningful insights from legal documents.**

Instead of forcing users to manually navigate hundreds of pages of dense legal language, Lexora creates a structured intelligence layer on top of documents.

### From this:

```text
Hundreds of pages
Dense legal language
Important clauses buried inside paragraphs
Manual searching
Hours of reading
```


### To this:

```text
        📄 DOCUMENT
             │
             ▼
        ┌───────────┐
        │ LEXORA AI │
        └─────┬─────┘
              │
     ┌────────┼────────┐
     ▼        ▼        ▼
  Summary   Clauses   Risks
     │        │        │
     └────────┼────────┘
              ▼
     Structured Insights
              │
              ▼
       Clear Understanding
```

---

# ✦ The Vision

Legal information is everywhere.

Understanding it shouldn't require spending hours decoding it.

Lexora aims to create a **personal legal knowledge workspace** where documents become searchable, structured, and easier to understand.

### **Upload. Understand. Search.**

That's the idea.

---

# ✦ Core Features

### 📄 Intelligent Document Workspace

Upload and organize legal documents in one place.

- Document management
- Document metadata
- Document categories
- Searchable workspace
- Recent documents
- Document viewer

---

### 🧠 AI Legal Intelligence

Turn lengthy documents into structured insights.

Lexora is designed to surface:

- Executive summaries
- Key legal points
- Parties involved
- Obligations
- Important clauses
- Risks
- Important dates
- Structured legal insights

---

### 🔎 Global Legal Search

Search across your legal knowledge base instead of opening documents one by one.

```text
"termination clause"
        │
        ▼
   Legal Search
        │
        ▼
Relevant Documents
        │
        ▼
Relevant Sections
        │
        ▼
Exact Context
```

---

### 📑 Document Intelligence Brief

Each document can be transformed into an **Intelligence Brief** containing the information that matters most.

The goal isn't to replace the document.

It's to make the document **understandable.**

---

### 📤 Seamless Upload Workflow

Lexora follows a simple document flow:

```text
UPLOAD
   ↓
PROCESS
   ↓
ANALYZE
   ↓
UNDERSTAND
   ↓
SEARCH
```

---

### 👤 Personal Legal Workspace

A focused workspace for managing documents, summaries, searches, and account settings.

---

# ✦ Product Flow

```mermaid
flowchart LR

A[Upload Document] --> B[Document Processing]
B --> C[AI Analysis]
C --> D[Intelligence Brief]
D --> E[Structured Insights]
E --> F[Global Search]
F --> G[Legal Knowledge Workspace]
```

---

# ✦ Architecture

Lexora follows a clean separation between the client, API, and data layer.

```text
┌─────────────────────────────────────┐
│              LEXORA                 │
│                                     │
│        React + Tailwind             │
│             Frontend                │
└──────────────────┬──────────────────┘
                   │
                   │ REST API
                   ▼
┌─────────────────────────────────────┐
│              HONO                   │
│                                     │
│        API / Middleware Layer       │
└──────────────────┬──────────────────┘
                   │
                   │ Drizzle ORM
                   ▼
┌─────────────────────────────────────┐
│          NEON POSTGRESQL            │
│                                     │
│             Data Layer              │
└─────────────────────────────────────┘
```

### Architecture Principles

- Modular frontend
- API-first backend
- Type-safe data access
- Separated concerns
- Scalable document architecture
- No direct database access from the client

---

# ✦ Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React + TypeScript |
| Styling | Tailwind CSS |
| Backend | Hono |
| ORM | Drizzle ORM |
| Database | Neon PostgreSQL |
| API | REST |
| Build Tool | Vite |
| Mobile | React Native + Expo |
| Language | TypeScript |

---

# ✦ Design System

Lexora uses an **Editorial Legal Luxury** visual language.

The interface is intentionally designed to feel closer to a premium legal publication than a conventional SaaS dashboard.

### Color Palette

| Token | Hex |
|---|---|
| Ivory | `#F5F1EA` |
| Paper | `#FAF8F4` |
| Border | `#E3DED6` |
| Ink | `#11100F` |
| Espresso | `#211B17` |
| Brown | `#49382C` |
| Muted | `#756A60` |
| Bronze | `#9A7047` |
| Gold | `#C19A5B` |
| Terracotta | `#B65F2A` |
| Burgundy | `#4A1F1B` |

### Typography

**Display**

- Cormorant Garamond
- Playfair Display
- Libre Baskerville

**Interface**

- Manrope
- Inter
- DM Sans

---

# ✦ Interface

The product is built around a focused legal workspace rather than a conventional dashboard.

### Core Screens

```text
/
├── Dashboard
├── Documents
│   └── Document Viewer
├── Upload
├── AI Summary
├── Search
├── Settings
└── Authentication
    ├── Login
    ├── Register
    └── Forgot Password
```

---

# ✦ Mobile

Lexora also includes a dedicated mobile experience built with:

**React Native + Expo + TypeScript**

The mobile application is designed specifically for smaller screens rather than simply shrinking the desktop interface.

### Mobile Navigation

```text
┌────────┬───────────┬────────┬─────────┐
│  Home  │ Documents │ Search │ Profile │
└────────┴───────────┴────────┴─────────┘
```

Current native features include:

- Email/password sign-in, account settings, and session expiry
- Tenant-scoped document list, search, extracted-text reader, and saved briefs
- Safe-area handling and mobile navigation

Native document selection, PDF rendering, and document sharing are deferred. Upload
documents through the web application while signed into the same chambers.

---

# ✦ Project Structure

```text
lexora/
  apps/
    web/         React + Vite frontend
    mobile/      React Native + Expo companion
    api/         Hono API, Drizzle migrations and integration tests
  packages/
    types/       Shared TypeScript contracts
  design-specs/  Product design references
  README.md
```

---

# ✦ Getting Started

## Prerequisites

Make sure you have installed:

- Node.js 22 LTS (22.3 or newer), or supported Node.js 20.16+ in the 20.x line; the API PDF parser requires one of these versions.
- npm
- Git
- Expo CLI for mobile development

---

## 1. Clone the Repository

```bash
git clone https://github.com/Sujal-Mishra/lexora.git

cd lexora
```

---

## 2. Install Dependencies

Run these from the repository root. Each app has its own lockfile in Phase 1; use the per-app commands below instead of a root workspace install.

```bash
npm ci --prefix apps/api --workspaces=false
npm ci --prefix apps/web --workspaces=false
npm ci --prefix apps/mobile --workspaces=false
```

## 3. Configure the database and API

Copy `apps/api/.env.example` to `apps/api/.env` and provide a PostgreSQL or Neon connection string. For Neon, use a pooled connection for the API and a direct connection for migrations.

```env
DATABASE_URL=postgresql://user:password@host/lexora?sslmode=verify-full
DATABASE_MIGRATION_URL=postgresql://user:password@direct-host/lexora?sslmode=verify-full
PORT=8787
WEB_ORIGIN=http://localhost:3000
```

Apply the versioned schema migrations once per database.

```bash
npm --prefix apps/api run db:migrate
```

The database must be reachable for authentication and document operations. Existing documents, users, chambers, sessions and summaries are stored in PostgreSQL. The original document files are stored in the API's persistent local upload directory (override with `UPLOADS_DIR`).

The web application defaults to `http://localhost:8787/api`. Override it in `apps/web/.env` using `VITE_API_BASE_URL` when needed. The mobile app defaults to `http://10.0.2.2:8787/api` for Android emulators. For an actual Android or iOS device (or an iOS simulator), set `EXPO_PUBLIC_API_BASE_URL` in `apps/mobile/.env` to an API address reachable from that device, including the `/api` suffix. Use HTTPS when sending credentials or documents over a real network.

Keep environment files and database credentials out of source control.

## 4. Run locally

Start the API and web app in separate terminals from the repository root.

```bash
npm run dev:api
npm run dev:web
```

Open http://localhost:3000/auth/register to create a chambers account with a password of at least 12 characters. Registration creates its administrator and a separate tenant. The administrator can add staff and advocates with initial passwords and reset their passwords from the chambers portal. Authenticated users can change their own password under Settings.

The API uses database-backed expiring sessions. Web clients use an HTTP-only cookie,
and native mobile clients use a bearer token held in memory (sign in again after
the app process restarts). The API validates tenant membership and role on every
protected request. Public email password recovery is unavailable until an email
delivery service is configured. Bar enrollment details are self-reported, not
verified against an external registry.

Start the mobile app with `npm run dev:mobile`.

### Verify the foundation

Run the database-backed API integration test only against a disposable, migrated
development database. Set `DATABASE_URL` for that test explicitly and never point
it at production or a database containing real legal/client records; it creates
and removes uniquely named synthetic chambers.

```bash
npm --prefix apps/api --workspaces=false run test:integration
npm run build:web
npm --prefix apps/mobile --workspaces=false run typecheck
npm --prefix apps/mobile --workspaces=false run lint
npm --prefix apps/mobile --workspaces=false run test:session
```

The mobile session checks use synthetic responses only and do not access the API
or database. Device/emulator UI testing is separate from typechecks and unit tests.

---

# ✦ API Layer

The frontend communicates with the backend through dedicated service modules.

```text
services/
│
├── authApi.ts
├── documentsApi.ts
├── summariesApi.ts
└── searchApi.ts
```

This keeps UI components independent from backend implementation details.

---

# ✦ Development Philosophy

Lexora is built around a few simple principles.

### 01 — Clarity over complexity

Legal software doesn't need to feel complicated.

### 02 — Information over decoration

Every visual element should help users understand or navigate information.

### 03 — Structure matters

Unstructured legal text becomes more useful when transformed into meaningful information.

### 04 — AI should assist understanding

Lexora is designed to help users interpret and navigate documents, not blindly replace professional legal judgment.

### 05 — Premium doesn't mean excessive

The interface uses typography, spacing, hierarchy, and restrained color rather than endless cards, gradients, and animations.

---

# ✦ Roadmap

- [x] Editorial legal design system
- [x] Dashboard
- [x] Documents workspace
- [x] Document viewer
- [x] Upload interface
- [x] AI summary interface
- [x] Global legal search interface
- [x] Settings
- [x] Authentication UI
- [x] React workspace structure
- [x] Hono API integration
- [x] PostgreSQL persistence and versioned migrations
- [x] Authentication foundation and tenant-scoped document access
- [x] Mobile authentication and read-only workspace integration
- [ ] End-to-end mobile native upload and PDF viewing
- [ ] Production-grade document processing and analysis
- [ ] AI document analysis
- [ ] Semantic search
- [ ] Production deployment and operational security review

---

# ✦ Security & Privacy

Legal documents can contain highly sensitive information.

Lexora is designed with separation between:

```text
Client
  ↓
API
  ↓
Authentication
  ↓
Database
```

Phase 1 includes a server-side authentication and tenant-isolation foundation.
Before production use, verify all authorization boundaries under load and complete:

- Durable private file storage, backup and retention policies
- Distributed rate limiting and security/audit monitoring
- Environment secret management and least-privilege database roles
- Encrypted transport and deployment-specific security configuration
- Document processing validation and legal/user-facing disclosures

---

# ✦ Disclaimer

**Lexora is an information and document-intelligence tool.**

AI-generated summaries and insights may contain errors or omissions and should not be treated as legal advice.

Always verify important information against the original document and consult a qualified legal professional where appropriate.

---

# ✦ Contributing

Contributions, ideas, and improvements are welcome.

```bash
git checkout -b feature/your-feature
```

Make your changes, test them, and open a pull request.

Before submitting a PR:

- Keep components modular
- Follow the existing design system
- Avoid unnecessary dependencies
- Keep secrets out of commits
- Test affected functionality
- Keep UX consistent across web and mobile

---

# ✦ Team

Built with caffeine, questionable sleep schedules, and an unreasonable amount of attention to typography.

<div align="center">

### **LEXORA**

**Understand More. Search Faster.**

<br/>

⚖️ · 📄 · 🧠 · 🔎

<br/>

*Legal intelligence, without the legal clutter.*

</div>
