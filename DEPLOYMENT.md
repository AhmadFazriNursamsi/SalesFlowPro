# SalesFlow Pro — Production Deployment Guide

This guide describes how to deploy, configure, verify, and maintain **SalesFlow Pro** in a production environment using Docker Compose or standalone releases.

---

## 1. Quick Prerequisites

- **Host OS:** Linux (Ubuntu 22.04/24.04 LTS recommended), macOS, or Windows Server.
- **Runtime Tools:**
  - Docker Engine 24.0+ and Docker Compose v2.20+
  - Node.js 24.18.0 (if running outside Docker)
  - MySQL 8.0+ (if using host/external database)
  - `wget` or `curl` for healthcheck probes
- **Network Ports:**
  - `3100`: Frontend application (Nginx reverse proxy)
  - `5000`: Backend API (internal service; reverse-proxied via Nginx `/api/`)
  - `3306`: MySQL (internal container or external managed database)

---

## 2. Extracting the Release Archive

If deploying from the standalone release ZIP archive:

```bash
# Extract the release bundle into your deployment directory
mkdir -p /opt/salesflowpro
unzip salesflow-pro-tenant-user-role-fix.zip -d /opt/salesflowpro
cd /opt/salesflowpro
```

Verify the checksum before deployment:

```bash
sha256sum salesflow-pro-tenant-user-role-fix.zip
```

---

## 3. Environment Configuration (`.env`)

Never commit `.env` files to version control or copy them into Docker build contexts.

### A. Backend Configuration (`backend/.env`)

Copy the template from `backend/.env.example`:

```bash
cp backend/.env.example backend/.env
chmod 600 backend/.env
```

Edit `backend/.env` with your actual production credentials:

```ini
# Application Port & Networking
PORT=5000

# Database Configuration (MySQL 8+)
# If using the dockerized db service: DB_HOST=db
# If using host MySQL: DB_HOST=127.0.0.1 or host.docker.internal
DB_HOST=db
DB_PORT=3306
DB_USER=salesflow
DB_PASSWORD=YOUR_STRONG_DB_PASSWORD
DB_NAME=db_salesflow_pro

# Session Security
AUTH_SESSION_TTL_HOURS=24

# Mandatory AES-256-GCM Encryption Key for AI Secrets at Rest
# Generate with: openssl rand -hex 32
AI_SECRET_ENCRYPTION_KEY=YOUR_64_CHAR_HEX_ENCRYPTION_KEY

# Upstream AI Provider API Keys (Optional Server Fallbacks)
GEMINI_API_KEY=
OPENAI_API_KEY=
ANTHROPIC_API_KEY=
```

### B. Mandatory Variables for System Administrator

| Variable | Description | Requirement | Example / Generator |
| :--- | :--- | :--- | :--- |
| `DB_NAME` | MySQL database name | **Mandatory** (Must be `db_salesflow_pro`) | `db_salesflow_pro` |
| `DB_USER` | MySQL database user | **Mandatory** | `salesflow` |
| `DB_PASSWORD` | MySQL database password | **Mandatory** | Strong alphanumeric secret |
| `DB_HOST` | MySQL database host | **Mandatory** | `db` (Docker) or `127.0.0.1` |
| `AI_SECRET_ENCRYPTION_KEY` | 32-byte key for AES-256-GCM encryption of stored AI credentials | **Mandatory** for AI features | Run: `openssl rand -hex 32` |

---

## 4. Database Migrations

The backend includes automated connection waiting (`waitForDatabase()`) and will retry connecting to MySQL for up to 30 seconds upon startup.

If running schema migrations or initial database seeds:

```bash
# 1. Connect to MySQL container or host
docker exec -i salesflowpro-db mysql -u root -p"$DB_ROOT_PASSWORD" db_salesflow_pro < backend/migrations/r36_legacy_system_cleanup.up.sql

# 2. Verify table integrity
docker exec -i salesflowpro-db mysql -u root -p"$DB_ROOT_PASSWORD" db_salesflow_pro -e "SHOW TABLES;"
```

> [!CAUTION]
> **Database Safety Notice:**  
> Never drop production tables or delete existing role records. Multi-tenant roles (`roles`, `role_permissions`, `tenant_users`, `tenant_user_roles`) are protected by active database constraints.

---

## 5. Building and Running with Docker Compose

### Option A: Local Build from Source

```bash
# Build images and start all services in detached mode
docker compose up --build -d

# Check running container status
docker compose ps
```

### Option B: Production Registry Deployment (GHCR)

Using pre-built images from GitHub Container Registry:

```bash
# Authenticate to GHCR
echo "$GHCR_TOKEN" | docker login ghcr.io -u tbcoding31 --password-stdin

# Deploy using production compose override
IMAGE_TAG=<COMMIT_SHA> docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

Or execute the included production deployment script:

```bash
chmod +x deploy.sh
./deploy.sh <COMMIT_SHA>
```

---

## 6. Host Reverse Proxy (Nginx) & SSL Setup (`salesflow.aplikasi-big.com`)

In production, HTTPS is terminated on the host server's Nginx reverse proxy, which forwards requests locally to the SalesFlow Pro frontend container listening on `127.0.0.1:3100`.

### A. Host Nginx Server Block Configuration

Create `/etc/nginx/sites-available/salesflow.aplikasi-big.com.conf`:

```nginx
# HTTP — redirect all traffic to HTTPS
server {
    listen 80;
    listen [::]:80;
    server_name salesflow.aplikasi-big.com;

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

# HTTPS — reverse proxy to SalesFlow Pro container
server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name salesflow.aplikasi-big.com;

    # SSL Certificates (managed by Let's Encrypt / Certbot)
    ssl_certificate /etc/letsencrypt/live/salesflow.aplikasi-big.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/salesflow.aplikasi-big.com/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;

    # Allow avatar and evidence uploads up to 25MB
    client_max_body_size 25M;

    # Reverse proxy to frontend container (port 3100)
    location / {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;

        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";

        proxy_connect_timeout 60s;
        proxy_send_timeout 60s;
        proxy_read_timeout 60s;

        # WebSocket support
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
```

### B. Enable Site and Obtain Free SSL with Certbot

1. **Enable the virtual host:**
   ```bash
   sudo ln -s /etc/nginx/sites-available/salesflow.aplikasi-big.com.conf /etc/nginx/sites-enabled/
   sudo nginx -t
   sudo systemctl reload nginx
   ```

2. **Obtain SSL certificate via Certbot:**
   ```bash
   sudo apt update && sudo apt install -y certbot python3-certbot-nginx
   sudo certbot --nginx -d salesflow.aplikasi-big.com
   ```

3. **Verify automatic SSL renewal:**
   ```bash
   sudo certbot renew --dry-run
   ```

---

## 7. Healthchecks and Monitoring

Both frontend and backend include automated healthchecks configured in Docker:

- **Backend Healthcheck:**
  ```bash
  curl -f http://127.0.0.1:5000/api/health
  # Response: OK (HTTP 200)
  ```

- **Frontend Healthcheck:**
  ```bash
  curl -f http://localhost:3100/
  # Response: HTTP 200
  ```

- **Domain Healthcheck (External HTTPS):**
  ```bash
  curl -f https://salesflow.aplikasi-big.com/api/health
  # Response: OK (HTTP 200)
  ```

- **Inspect Container Health:**
  ```bash
  docker compose ps
  ```

- **Inspect Logs:**
  ```bash
  # View combined recent logs
  docker compose logs -f --tail=100

  # View specific service logs
  docker compose logs -f backend
  docker compose logs -f frontend
  docker compose logs -f db
  ```

---

## 8. Zero-Data-Loss Updates

To update an existing installation without losing database data, uploaded evidence, or user avatars:

1. **Backup Database First:**
   ```bash
   docker exec salesflowpro-db mysqldump -u root -p"$DB_ROOT_PASSWORD" db_salesflow_pro > "backup_$(date +%Y%m%d_%H%M%S).sql"
   ```

2. **Pull and Restart Containers:**
   ```bash
   git pull origin main
   docker compose up --build -d
   ```

3. **Verify Volumes are Preserved:**
   - Database files reside in named volume: `salesflow-db-data`
   - Uploads, avatars, and evidence reside in named volume: `salesflow-storage` (mapped to `/app/storage` in container)

> [!WARNING]
> **NEVER execute `docker compose down -v`** in a production environment. The `-v` flag deletes named persistent volumes, resulting in irreversible loss of database data and uploaded files. Use `docker compose down` (without `-v`) or `docker compose restart`.

---

## 9. Rollback Procedures

If a rollback to the verified checkpoint tag is required:

```bash
# 1. Fetch tags from remote
git fetch --tags

# 2. Checkout the verified checkpoint tag
git checkout checkpoint/tenant-user-role-fix

# 3. Rebuild and restart services
docker compose -f docker-compose.yml up --build -d

# 4. Verify service health
./deploy.sh checkpoint/tenant-user-role-fix
```
