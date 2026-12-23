## ADDED Requirements
### Requirement: Local diagnostic history
The monitor SHALL persist only allowlisted observations when explicitly enabled.

#### Scenario: Repeated heartbeat
- **WHEN** the same completed call is observed twice
- **THEN** the report counts one result and preserves its original time
