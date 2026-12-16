---
name: incident
description: Review one incident - what was read, the timeline around it, what the records and runbooks say, and steps for a person. Give its number (for example /incident 17); without one, review the most severe open incident.
---

# Incident review

The incident: $ARGUMENTS

## Read

1. `mcp__estate__incidents` if no number was given, to pick the most severe open one; then `mcp__estate__incident` with its id.
2. The reading the incident's rule rests on, now: `mcp__estate__site` for its site, `mcp__estate__seats` for a seat rule, `mcp__estate__hunters` for a lot or a halt.
3. The same reading at the moment it opened (`at` = the opening time), to see what was different then.
4. `mcp__estate__timeline` for the events around the opening time.
5. `mcp__estate__glossary` for the alert or the term in its title, then `mcp__estate__knowledge` (kind runbook, then record) for the procedure and for the last time it happened. Use `mcp__estate__document` to read the passage in full before quoting a step from it.

## Write

1. One line: what is wrong, since when, and whether it still holds now.
2. **What was read** - the incident's evidence, as the Watcher kept it.
3. **Now against then** - what the reading says now and what it said when the incident opened.
4. **Around it** - the events of the timeline close to the opening time.
5. **What the records say** - the runbook or record, by name, with the steps it gives. Quote, do not paraphrase a procedure. Say when no document covers it.
6. `> [!ACTION]` - the steps for a person, numbered, each with what to check first. You take none of them. Never suggest a restart, a launch or a kill as a first step unless the runbook does.
7. `> [!NOTE]` - what is not known: a reading that is OLD, a site not read, a diagnosis that is an AI's opinion and not a reading.
