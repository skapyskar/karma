# Offline storage and synchronization

Both clients use account-scoped IndexedDB. They render confirmed tasks with the ordered outbox replayed on top. Task writes enter the queue before network dispatch. IndexedDB operations resolve at transaction completion. Each acknowledged task or deletion is committed locally with the removal of its outbox entry. Permanent rejections and version conflicts stay available for review. Temporary push failures use exponential backoff. The web dashboard retries on mount, foregrounding, network recovery and a foreground interval.

Push and pull require both a valid database session and the expected account ID. PostgreSQL locks the user row before task writes. A single transaction holds the lock, executes the operation and stores its receipt. Receipts bind the stable mutation ID to a canonical payload hash and return the original outcome on replay. Legacy receipts with ambiguous provenance require review.

A task trigger records per-account revisions under a transaction-held clock lock. Pull reads changed task IDs, current task rows and deletions in a repeatable-read transaction. Each page and its cursor commit together in IndexedDB. Progression, recent day logs and Fam memberships are refreshed with pull. Fam content and mutations still rely on the online APIs.

The feed is retained indefinitely for now. Offline habit completion uses a stable client instance ID and projects subsequent ticks onto that instance. Long-delayed habit completions and conflict resolution across different calendar days need further coverage. Existing browser tabs can recover from transient network loss. An offline cold start of the web application still requires an application shell cache.
