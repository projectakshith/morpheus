# Network Surface Discovery & Service Fingerprinting Guide

This domain guide provides operational instructions for mapping, fingerprinting, and evaluating network-level attack surfaces (ports, daemons, protocol banners, TLS endpoints, and management interfaces).

## 1. Phase 1: Port Scanning & Active Host Mapping
- **Objective**: Discover open listening ports, transport protocols (TCP/UDP), and basic reachability without getting trapped in port-scan tarpits or rate-limit blocks.
- **Tools**: `security_recon`, `bash` (using `nc`, `nmap` where installed, or custom socket test scripts).
- **Execution Workflow**:
  1. *Quick TCP Sweep*: Target top standard ports: 80, 443, 8080, 8443, 22, 21, 25, 3306, 5432, 6379, 27017, 8000, 9000, 3000, 5000.
  2. *Full Port Sweep (When Authorized)*: Scan high-range ports (1024-65535) for management interfaces, Prometheus endpoints (`9090`), Spring actuators (`8081`), Docker daemons (`2375`), and staging services.
  3. *UDP Target Identification*: DNS (53), SNMP (161), NTP (123), TFTP (69), and WireGuard/OpenVPN ports.

## 2. Phase 2: Service Banner Grabbing & Protocol Identification
- **Raw Banner Harvesting**:
  - Connect with `nc -nv <ip> <port>` or custom TCP script and send raw probe bytes (`HEAD / HTTP/1.0\r\n\r\n`, `HELP\r\n`, `\r\n`).
  - SSH Banners: Extract SSH server strings (`SSH-2.0-OpenSSH_8.2p1 Ubuntu-4ubuntu0.5`). Note the OS package suffix (`Ubuntu-4ubuntu0.5`) to fingerprint exact distro release.
  - FTP/SMTP Banners: Inspect welcome banners for software versions (e.g., `220 ProFTPD 1.3.5 Server`, `220 Postfix`).
- **TLS Handshake & Certificate Metadata**:
  - Use `openssl s_client -connect <host>:<port> -servername <host>` to extract:
    - Subject Alternative Names (SANs) for discovering related subdomains and internal staging hosts.
    - Issuer CA (Let's Encrypt vs internal private CA).
    - Certificate expiry and serial numbers.

## 3. Phase 3: Vulnerability Identification & Service Exploitation
- **Default & Anonymous Credentials**:
  - Database Services: Anonymous login or default passwords on Redis (`redis-cli -h <host> ping`), MongoDB unauth access, PostgreSQL (`postgres:postgres`), MySQL (`root` with blank password).
  - Message Queues: RabbitMQ (`guest:guest` on port 15672), Kafka, ActiveMQ.
  - Management Portals: Default admin credentials on Jenkins (`admin:admin`), Tomcat Manager (`tomcat:s3cret`), Webmin (`admin`).
- **Exposed Remote Management & Legacy Protocols**:
  - Unencrypted protocols: Telnet (23), rsh/rlogin (513, 514), unauthenticated VNC (5900).
  - Remote Execution Interfaces: Docker daemon API on port 2375 (query `GET /v1.24/containers/json` to verify root container execution), Kubernetes Kubelet API on port 10250.
- **Protocol Downgrade & TLS Weaknesses**:
  - Support for obsolete ciphers (RC4, 3DES) or deprecated protocols (SSLv3, TLS 1.0, TLS 1.1).

## 4. Phase 4: Output Recording & Evidence Receipts
- Record every open port, verified banner, and negative observation in `security_state`.
- Format:
  ```markdown
  | Host / IP | Port / Proto | Service / Daemon | Banner String | Status | Evidence Reference |
  | :--- | :--- | :--- | :--- | :--- | :--- |
  | 192.0.2.1 | 22/TCP | OpenSSH 8.2p1 | SSH-2.0-OpenSSH_8.2p1 Ubuntu | confirmed | recon/port-22.log |
  | 192.0.2.1 | 6379/TCP | Redis 6.0.9 | PONG (unauthenticated) | confirmed | loot/redis-auth.txt |
  | 192.0.2.1 | 2375/TCP | Docker API | Docker/19.03.12 (Linux) | confirmed | loot/docker-info.json |
  ```
- **Next Step Selection**:
  - If Web/HTTP port identified -> Load `field_guide("web/map")`.
  - If Redis/DB port unauthenticated -> Load `field_guide("exfil")` and `field_guide("secrets")`.
  - If Docker/Kubelet exposed -> Load `field_guide("infra/cloud-metadata")`.
