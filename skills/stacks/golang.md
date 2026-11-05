---
name: golang
category: stacks
description: Production Go systems, Clean Architecture, errgroup, and concurrency
triggers: ["golang", "go", "goroutines", "errgroup", "context", "effective go", "go test"]
---

# Production Go Systems Engineering & Clean Architecture

Go emphasizes simplicity, explicit error handling, and robust concurrency primitives. High-performance Go services maintain strict boundary decoupling using Clean Architecture, propagate `context.Context` through every layer, coordinate concurrent tasks with `errgroup`, and verify race safety via `go test -race`.

---

## 1. Directory Structure: Standard Go Layout

Production Go codebases use the canonical standard layout to prevent dependency leaks:

```text
project-root/
├── cmd/
│   └── api/
│       └── main.go           # Thin composition root: wires dependencies & starts server
├── internal/                 # Protected: cannot be imported by external Go modules
│   ├── domain/               # Pure domain entities, value objects & repository interfaces
│   ├── usecase/              # Application business rules and interactors
│   ├── adapter/
│   │   ├── handler/          # HTTP / gRPC delivery mechanisms
│   │   └── repository/       # Database persistence implementations (PostgreSQL / Redis)
│   └── platform/             # Configuration, telemetry, logging
├── go.mod
└── go.sum
```

---

## 2. Interface Segregation: "Accept Interfaces, Return Structs"

1. **Consumers Define Interfaces**: Do not declare an interface in the package that implements it. The consumer package defines the exact minimal interface it requires.
2. **Keep Interfaces Minimal**: Prefer small, single-method interfaces (`io.Reader`, `io.Writer`) over large, monolithic contracts.

```go
package usecase

import (
	"context"
	"project-root/internal/domain"
)

// The consumer defines the exact minimal contract it needs
type UserRepository interface {
	GetByID(ctx context.Context, id domain.UserID) (*domain.User, error)
}

type UserService struct {
	repo UserRepository // Accepts interface
}

func NewUserService(repo UserRepository) *UserService {
	return &UserService{repo: repo} // Returns concrete struct pointer
}
```

---

## 3. Context Propagation & Structured Concurrency (`errgroup`)

### Context Propagation Rules
- Always pass `ctx context.Context` as the **first parameter** of every function involving I/O, database access, or network calls.
- **Never store `context.Context` inside a struct**. Context represents request lifetime and must flow down the call stack.

### Structured Concurrency with `errgroup.WithContext`
When running multiple concurrent sub-tasks (e.g. parallel API calls or batch database queries), never manage raw channels and wait groups manually if an error in one should abort the rest. Use `golang.org/x/sync/errgroup`:

```go
package handler

import (
	"context"
	"fmt"
	"golang.org/x/sync/errgroup"
)

func (h *Handler) GetDashboard(ctx context.Context, tenantID string) (*DashboardData, error) {
	// If any task returns an error, g cancels derivedCtx for all other tasks
	g, derivedCtx := errgroup.WithContext(ctx)

	var billing BillingData
	var telemetry TelemetryData

	// Task 1: Fetch billing data concurrently
	g.Go(func() error {
		var err error
		billing, err = h.billingService.Fetch(derivedCtx, tenantID)
		if err != nil {
			return fmt.Errorf("failed fetching billing: %w", err)
		}
		return nil
	})

	// Task 2: Fetch telemetry concurrently
	g.Go(func() error {
		var err error
		telemetry, err = h.telemetryService.Fetch(derivedCtx, tenantID)
		if err != nil {
			return fmt.Errorf("failed fetching telemetry: %w", err)
		}
		return nil
	})

	// Wait blocks until all goroutines finish or the first error is encountered
	if err := g.Wait(); err != nil {
		return nil, err
	}

	return &DashboardData{Billing: billing, Telemetry: telemetry}, nil
}
```

---

## 4. Idiomatic Error Handling Architecture

- **No Panics for Flow Control**: `panic` is reserved strictly for unrecoverable programmer errors during startup (e.g. invalid regex compilation). Routine runtime errors must be returned as `error`.
- **Wrap Errors with Context**: Always wrap errors with `%w` to preserve the causal chain:
  ```go
  if err != nil {
      return fmt.Errorf("reading tenant config for id '%s': %w", tenantID, err)
  }
  ```
- **Inspect Errors with `errors.Is` and `errors.As`**:
  ```go
  if errors.Is(err, sql.ErrNoRows) {
      // Handle not found
  }

  var netErr net.Error
  if errors.As(err, &netErr) && netErr.Timeout() {
      // Handle network timeout
  }
  ```

---

## 5. Table-Driven Testing

Table-driven testing is the standard pattern for testing in Go. It isolates test cases into clean data matrices:

```go
package validator_test

import (
	"testing"
	"project-root/internal/validator"
)

func TestValidateEmail(t *testing.T) {
	tests := []struct {
		name    string
		email   string
		wantErr bool
	}{
		{name: "valid standard email", email: "user@example.com", wantErr: false},
		{name: "missing at symbol", email: "userexample.com", wantErr: true},
		{name: "empty string", email: "", wantErr: true},
		{name: "whitespace padded", email: "  user@example.com  ", wantErr: false},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel() // Enable parallel execution
			err := validator.ValidateEmail(tt.email)
			if (err != nil) != tt.wantErr {
				t.Fatalf("ValidateEmail(%q) error = %v, wantErr %v", tt.email, err, tt.wantErr)
			}
		})
	}
}
```

---

## 6. Agent Anti-Patterns & Catastrophic Traps
*   **Data Races on Shared Maps**: Concurrently reading and writing to a standard Go `map` without a `sync.RWMutex`. Always run `go test -race ./...` to detect race conditions before finalizing code.
*   **Goroutine Leaks on Ticker**: Creating `time.Tick()` inside a function without calling `ticker.Stop()`. The ticker and its channel will never be garbage collected. Use `ticker := time.NewTicker(...)` with `defer ticker.Stop()`.
*   **Ignoring Shadowed Variables with `:=`**: Inadvertently shadowing an outer variable inside an `if` block (`if val, err := ...`), causing the outer variable to remain unset.
