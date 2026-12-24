import test from "node:test";
import assert from "node:assert/strict";
import { extractFacts, findAmounts, findDates, splitSentences } from "../dist/services/caseFacts.js";
import { analyseMatter, editDistance } from "../dist/services/caseAnalysis.js";
import { docketNumber, judgmentBody } from "../dist/publicPrecedent/judgmentText.js";

// All people, numbers and events below are invented.
const doc = (id, ...pages) => ({ id, title: id, pages: pages.map((text, i) => ({ page: i + 1, text, source: "text-layer" })) });
const isos = text => findDates(text).map(d => d.iso);
const conflicts = (...docs) => analyseMatter(docs).conflicts();

test("Indian date formats, day first, and impossible dates", () => {
  assert.deepEqual(isos("on 12.03.2023, 05/04/2023 and 7-6-2022"), ["2023-03-12", "2023-04-05", "2022-06-07"]);
  assert.deepEqual(isos("12th March, 2023; 3 rd day of April 2023; March 9, 2021; 2020-01-31"), ["2023-03-12", "2023-04-03", "2021-03-09", "2020-01-31"]);
  assert.deepEqual(isos("in February 2015"), ["2015-02"]);
  assert.deepEqual(isos("31.02.2023 and 45/01/2023"), []);
  assert.deepEqual(isos("Civil Appeal No. 12/3/2023/A and W.P. 1067 of 1992"), []);
  assert.deepEqual(extractFacts(doc("hi", "दिनांक १२ मार्च २०२३ को घटना हुई।")).dates.map(d => [d.iso, d.topic]), [["2023-03-12", "incident"]]);
});
test("Indian money formats", () => {
  assert.deepEqual(findAmounts("Rs. 5,00,000/- and ₹2.5 crore, Rs.15 lakhs, INR 900").map(a => a.rupees), [500000, 25000000, 1500000, 900]);
});
test("sentences survive abbreviations and line wraps, and quotes match their offsets", () => {
  const text = "1. Mr. A. K. Rao paid Rs. 5,000 to M/s. Orbit Ltd. on\n12.03.2023. He then left.\n2. Date of notice: 14.03.2023\nPlace: Pune";
  const parts = splitSentences(text).map(s => text.slice(s.start, s.end));
  assert.equal(parts.length, 4); assert.ok(parts[0].endsWith("12.03.2023."));
  for (const fact of extractFacts(doc("a", text)).dates) assert.equal(text.slice(fact.sentence.start, fact.sentence.end), fact.sentence.quote);
});
test("timeline is ordered, merges one event from two records, and keeps both sources", () => {
  const events = analyseMatter([
    doc("complaint", "The legal notice was sent to the accused on 20.05.2023 by registered post.", "The cheque was dishonoured on 02.05.2023 for insufficient funds."),
    doc("affidavit", "The legal notice was sent to the accused on 20th May 2023 by registered post."),
  ]).timeline();
  assert.deepEqual(events.map(e => [e.date, e.label]), [["2023-05-02", "Dishonour"], ["2023-05-20", "Notice"]]);
  assert.deepEqual(events[1].sources.map(s => [s.documentId, s.page]), [["complaint", 1], ["affidavit", 1]]);
  assert.ok(events[1].people.includes("Accused"));
});
test("finds planted conflicts and groups agreeing records on one side", () => {
  const found = conflicts(
    doc("fir", "FIR No. 123/2023 was registered. The accident took place on 12.03.2023 near Shivaji Chowk at about 9 pm.", "The accused Mr. Ramesh Kulkarni paid nothing."),
    doc("statement", "The accident took place on 12.03.2023 near Shivaji Chowk. The witness Mr. Ramesh Kulkarny was driving."),
    doc("claim", "The accident took place on 21.03.2023 near Shivaji Chowk. FIR No. 132/2023 is annexed."),
  );
  const date = found.find(c => c.kind === "date"); assert.equal(date.label, "Incident date");
  assert.deepEqual(date.sides.map(s => [s.value, s.sources.length]), [["12 March 2023", 2], ["21 March 2023", 1]]);
  assert.ok(found.some(c => c.kind === "reference" && c.label === "FIR number"));
  assert.deepEqual(found.find(c => c.label === "Similar names").sides.map(s => s.value).sort(), ["Ramesh Kulkarni", "Ramesh Kulkarny"]);
});
test("finds different amounts for the same cheque, and opposite statements", () => {
  const found = conflicts(
    doc("complaint", "The accused issued cheque No. 163044 for a sum of Rs. 6,95,204/- towards repayment. The accused received the legal notice at the Nashik address."),
    doc("reply", "Cheque No. 163044 was for a sum of Rs. 5,95,204/- only. The accused never received the legal notice at the Nashik address."),
  );
  const amount = found.find(c => c.kind === "amount"); assert.equal(amount.strength, "strong");
  assert.deepEqual(amount.sides.map(s => s.value).sort(), ["₹5,95,204", "₹6,95,204"]);
  assert.deepEqual(found.find(c => c.kind === "statement").sides.map(s => s.sources[0].documentId), ["complaint", "reply"]);
});
test("does not flag separate events, separate cheques, or a record that mentions both values", () => {
  assert.deepEqual(conflicts(
    doc("a", "The legal notice was sent to the tenant on 05.03.2023."), doc("b", "The legal notice was received by the tenant on 08.03.2023.")), []);
  assert.deepEqual(conflicts(
    doc("a", "The accused issued cheque No. 163044 dated 01.02.2023 for Rs. 50,000 towards rent."), doc("b", "The accused issued cheque No. 163045 dated 01.03.2023 for Rs. 60,000 towards rent.")), []);
  assert.deepEqual(conflicts(
    doc("a", "The lease agreement was executed between the parties on 01.04.2020. A second lease agreement was executed between the parties on 01.04.2022."),
    doc("b", "The lease agreement was executed between the parties on 01.04.2022.")).filter(c => c.kind === "date"), []);
  assert.deepEqual(conflicts(doc("a", "Mr. Suresh Sharma signed it."), doc("b", "Mr. Suresh Verma signed it.")), []);
});
test("a name at the end of a line does not swallow the next field", () => {
  const found = conflicts(doc("a", "Paid to Mr. Ramesh Kulkarni on demand."), doc("b", "Account holder: Mr. Ramesh Kulkarny\nCheque No. 163044 was returned."));
  assert.deepEqual(found.map(c => c.sides.map(s => s.value).sort()), [["Ramesh Kulkarni", "Ramesh Kulkarny"]]);
});
test("finding IDs are stable but change when evidence changes", () => {
  const a = doc("a", "The accident took place on 12.03.2023 near Shivaji Chowk."), b = doc("b", "The accident took place on 21.03.2023 near Shivaji Chowk.");
  const [first] = conflicts(a, b), [again] = conflicts(b, a), [more] = conflicts(a, b, doc("c", "The accident took place on 21.03.2023 near Shivaji Chowk."));
  assert.equal(first.id, again.id); assert.notEqual(first.id, more.id);
  assert.equal(editDistance("123/2023", "132/2023"), 1);
});
test("judgment text leaves out editorial headnotes", () => {
  const pages = ["X v. Y\n(Civil Appeal No. 12 of 2021)\nHeadnotes\nEditor summary", "Judgment / Order of the Supreme Court\nJudgment\n1. Leave granted.", "2. Dismissed.\n† Headnotes prepared by: Someone"];
  assert.deepEqual(judgmentBody(pages), [{ page: 2, text: "Judgment\n1. Leave granted." }, { page: 3, text: "2. Dismissed." }]);
  assert.equal(docketNumber(pages[0]), "Civil Appeal No. 12 of 2021"); assert.deepEqual(judgmentBody(["no marker"]), []);
  for (const line of ["The following Judgment of the Court was delivered:", "The Judgments* of the Court were delivered by", "The following Judgment and order of the Court were delivered :", "The Order of the Court was passed by"])
    assert.deepEqual(judgmentBody(["Editor summary\n" + line + "\n1. Leave granted."]), [{ page: 1, text: "1. Leave granted." }], line);
});
