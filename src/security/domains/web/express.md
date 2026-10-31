# Web Domain Guide: Node.js & Express

Target stack: Node.js runtimes using Express, Fastify, or Connect middleware.

## 1. Key Vulnerability Vectors
- **Prototype Pollution**:
  - Unsanitized deep merges (`lodash.merge`, object assign loops) where `__proto__` or `constructor.prototype` can be manipulated via JSON payloads.
  - Check for gadget execution or downstream property injection leading to authentication bypass or RCE.
- **Middleware Ordering & Header Tampering**:
  - Trust proxy misconfiguration (`app.set('trust proxy', true)` without specific subnet restrictions) enabling IP spoofing via `X-Forwarded-For`.
  - Body-parser limits: JSON/urlencoded payload size limits leading to CPU or memory saturation; raw buffer parsing flaws.
  - Parameter pollution: query string arrays vs single strings (`req.query.id` being an array when single string expected).
- **Session & Cookie Handling**:
  - `cookie-session` vs `express-session`: Weak secret keys used in cookie HMAC signing; missing `httpOnly`, `secure`, or strict `sameSite` flags.
- **Template & Rendering Engines**:
  - EJS / Pug / Handlebars: Unescaped interpolation (`<%-` in EJS, `!=` in Pug) leading to XSS; template injection if user input reaches template compilation.
- **Database & Query Layer**:
  - Mongoose / MongoDB operator injection: passing unvalidated JSON bodies directly into `.find(req.body)` allowing `{ "$ne": null }` or `{ "$gt": "" }`.
  - Sequelize / Prisma / TypeORM: Raw queries (`sequelize.query`) without parameter bindings.

## 2. Methodology & Discriminating Probes
- **Step 1: Header & Middleware Fingerprint**: Inspect `X-Powered-By: Express`, cookie names (`connect.sid`), and error stack format.
- **Step 2: Prototype Pollution Probe**: Send test payload `{"__proto__":{"status":999}}` on JSON endpoints and check for reflected behavior without target disruption.
- **Step 3: Array Parameter Pollution**: Test duplicate query parameters `?id=1&id=2` against endpoints expecting a scalar.
- **Step 4: MongoDB Operator Test**: On JSON login/search routes, supply `{"username": {"$ne": ""}, "password": {"$ne": ""}}` to verify operator filtration.
