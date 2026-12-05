# Implementation sequence

1. Pin Node, install local dependencies, and verify the dedicated database using a read-only connection.
2. Implement PostgreSQL persistence, reviewed migrations, provider normalization, quota reservations, retention and the disabled worker.
3. Build cached read endpoints, scanner, asset and route details, watchlist and read-only portfolio.
4. Test domain logic and storage in isolation. Check the production build, both themes and responsive browser workflows.
