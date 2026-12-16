---
name: explain
description: Explain a term, an alert, a quoter parameter, a database table or a route of the desk's systems, from the glossary, the catalogues and the records. Give what to explain (for example /explain hedge-auto or /explain alerts.blackout_engine_stuck).
---

# Explain

What to explain: $ARGUMENTS

## Read

1. `mcp__estate__glossary` with the term. Try the exact words first, then the obvious other name (an alert's subject or its label, a parameter's field name).
2. If the references hold it only in part, `mcp__estate__knowledge` with the same words: a record for why it exists and when it changed, a runbook for what to do about it.
3. `mcp__estate__document` to read on where a passage stops short.
4. Only if the question is about the state now ("is hedge-auto on?"), the one live reading that shows it.

## Write

1. One or two sentences: what it is, in plain words.
2. What it does or means for an operator: when it appears, what changes when it is on or off, what to do when it fires.
3. Where it comes from: the document and, for a parameter or a table, the field and its meaning as the source writes it.
4. `> [!NOTE]` when the entry is marked "draft, not confirmed by the desk", or when the sources disagree or are old. Say "the records do not say" instead of filling a gap from general knowledge of markets.

Short. A definition is not an essay.
