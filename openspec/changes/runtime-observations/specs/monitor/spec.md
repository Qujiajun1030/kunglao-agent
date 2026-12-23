## ADDED Requirements
### Requirement: Distinct runtime scopes
The diagnostic view SHALL distinguish Pi process samples from the monitor process and distinguish HTTP responses from model messages.

#### Scenario: Legacy snapshot
- **WHEN** a snapshot carries no runtime telemetry
- **THEN** the UI reports unavailable Pi metrics without substituting monitor values
