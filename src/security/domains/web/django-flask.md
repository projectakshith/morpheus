# Layer 2: Python Web Frameworks (Django, Flask, FastAPI)

Target stack: Python application servers running Django, Flask, FastAPI, Tornado, or Pyramid.

## 1. Key Vulnerability Vectors
- **Server-Side Template Injection (SSTI)**:
  - Jinja2 template rendering using `render_template_string(user_input)` instead of static templates.
  - Test expressions: `{{ 7*7 }}` returning `49`, `{{ config.items() }}` disclosing secret keys in Flask.
- **Insecure Deserialization**:
  - `pickle.loads()`, `yaml.load(Loader=yaml.Loader)` without SafeLoader, and unsanitized session serialization.
- **Secret Key & Session Signing**:
  - Django `SECRET_KEY` or Flask `app.secret_key` disclosure via debug pages or `.env` files.
  - Weak static keys allowing session cookie forgery via tools like `flask-unsign`.
- **FastAPI / Pydantic Validation & Injection**:
  - Pydantic models with loose validation allowing arbitrary JSON dictionary assignment.
  - Async concurrency deadlocks or race conditions on shared database sessions.
- **ORM & Filter Injection**:
  - Django ORM field lookups with user-controlled lookup parameters (`filter(**{lookup: value})`).
  - SQLAlchemy raw SQL execution (`session.execute(text(f"SELECT ... {user_input}"))`).

## 2. Discriminating Probes
- **Debug Page Check**: Send malformed input to trigger a 500 error; check for Werkzeug interactive debugger (`/console`) or Django `DEBUG = True` traceback.
- **Jinja2 SSTI Probe**: Inject `{{7*'7'}}` into search or profile fields; look for `7777777` (Jinja2) vs `49` (Twig/ERB).
- **Session Signature Test**: Decode Flask base64 session cookie timestamp and test signature with common defaults (`secret`, `dev`, `app`).
