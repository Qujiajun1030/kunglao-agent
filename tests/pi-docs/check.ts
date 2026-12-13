import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
export default function (pi) {
  pi.registerCommand("doc-check", {
    description: "Four-session document test",
    handler: async (_, ctx) => {
      const report = { events: [], sessions: [], passed: false };
      try {
        const m = globalThis[Symbol.for("pi-subagents:manager")];
        assert(m, "missing manager");
        pi.events.on("subagents:child:session-created", (e) =>
          report.sessions.push(e.sessionId),
        );
        for (const event of ["completed", "failed"])
          pi.events.on("subagents:" + event, (e) =>
            report.events.push({ id: e.id, type: e.type, event }),
          );
        const run = (type, prompt, cwd = ctx.cwd) =>
          m.spawn(pi, ctx, type, prompt, {
            description: "Document test",
            cwd,
            isBackground: false,
            isolated: true,
            inheritContext: false,
            maxTurns: 2,
          });
        assert.throws(
          () => run("doc-reader", "unused", ctx.cwd + "/nonexistent-folder-19"),
          /directory|exist|cwd/i,
        );
        report.invalidDirectoryRejected = true;
        const docs = ["A", "B", "C"].map((n) =>
          readFileSync(n + ".md", "utf8").trim(),
        );
        const ids = docs.map((doc) =>
          run(
            "doc-reader",
            `Extract item and count. Reply with your required role prefix then ITEM=NUMBER. No other words.\n${doc}`,
          ),
        );
        await m.waitForAll();
        const collect = (id) => {
          const { status, result, startedAt, completedAt, toolUses } =
            m.getRecord(id);
          return { id, status, result, startedAt, completedAt, toolUses };
        };
        const rows = (report.rows = ids.map(collect));
        assert.equal(new Set(ids).size, 3);
        assert(
          Math.max(...rows.map((r) => r.startedAt)) <
            Math.min(...rows.map((r) => r.completedAt)),
          "reader lifetimes must overlap",
        );
        assert.deepEqual(
          rows.map((r) => r.result?.trim()),
          ["doc-reader Plum=12", "doc-reader Lime=7", "doc-reader Pear=9"],
        );
        const review = run(
          "doc-checker",
          `Compare these documents and extracted data. If every item matches, reply with your required role prefix then PASS and the sum of counts. Otherwise reply FAIL. No other words.\n${docs.join("\n")}\n${rows.map((r) => r.result).join("\n")}`,
        );
        await m.waitForAll();
        report.review = collect(review);
        assert.equal(report.review.result?.trim(), "doc-checker PASS 28");
        assert.equal(new Set(report.sessions).size, 4);
        for (const row of [...rows, report.review])
          assert.equal(row.toolUses, 0);
        for (const id of [...ids, review])
          assert.equal(
            report.events.filter((e) => e.id === id && e.event === "completed")
              .length,
            1,
          );
        const cancelled = run(
          "doc-reader",
          "Extract the count from # Cherry Count 5.",
        );
        // waitForAll skips records once their status changes to stopped.
        const pending = m.getRecord(cancelled).promise;
        pi.events.emit("subagents:rpc:stop", {
          requestId: "cancel-test",
          agentId: cancelled,
        });
        await pending;
        report.cancelled = m.getRecord(cancelled).status;
        assert(["stopped", "aborted"].includes(report.cancelled));
        assert.deepEqual(
          report.events.filter((e) => e.id === cancelled).map((e) => e.event),
          ["failed"],
        );
        report.passed = true;
      } catch (error) {
        report.failure = String(error);
      } finally {
        writeFileSync("report.json", JSON.stringify(report, null, 2));
      }
    },
  });
}
