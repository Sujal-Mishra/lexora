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
  assert.deepEqual(isos("04. 04.10.2016 None appears"), ["2016-10-04"]); assert.deepEqual(isos("on 17.02.2021/18.02.2021, the"), ["2021-02-17", "2021-02-18"]);
  assert.deepEqual(isos("THE 13™ DAY OF JULY, 2024; 31° day of March 2021; 15\" DAY OF APRIL, 2016; 4thOctober, 2021"), ["2024-07-13", "2021-03-31", "2016-04-15", "2021-10-04"]);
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
test("catches a slipped court order date, but not another court's order or a distant date", () => {
  const appeal = doc("appeal", "The trial court convicted the appellant by its judgment and order dated 18.06.2004 under Section 302.");
  const [found] = conflicts(appeal, doc("reply", "The order dated 13.06.2004 of the trial court convicted the appellant after a full trial."));
  assert.equal(found.label, "Order or judgment date"); assert.equal(found.strength, "possible");
  assert.deepEqual(conflicts(appeal, doc("b", "The High Court by order dated 13.06.2004 convicted the appellant after a full trial.")), []);
  assert.deepEqual(conflicts(appeal, doc("b", "The trial court convicted the appellant by an order dated 02.11.2009 in another trial.")), []);
});
test("catches one wrong digit in an amount described differently", () => {
  const [found] = conflicts(doc("a", "He admits a payment of Rs. 15,00,000/- to the seller in cash."), doc("b", "There is no receipt for the payment of Rs. 16,00,000/- which the seller now disputes."));
  assert.equal(found.label, "Payment amount"); assert.deepEqual(found.sides.map(side => side.value).sort(), ["₹15,00,000", "₹16,00,000"]);
});
test("catches a slipped date inside one record", () => {
  const pages = ["The appellant was produced before the Magistrate after arrest on 06.03.2022.", "He was arrested on 06.03.2022 and produced before the Magistrate."];
  assert.deepEqual(conflicts(doc("a", ...pages)), []);
  const [found] = conflicts(doc("a", ...pages, "He was produced before the Magistrate after arrest on 06.03.2024."));
  assert.equal(found.label, "Dates inside one record");
  assert.deepEqual(found.sides.map(side => side.value).sort(), ["6 March 2022", "6 March 2024"]);
});
test("reads names given after a role, without swallowing ordinary words", () => {
  const names = text => extractFacts(doc("a", text)).names.map(fact => fact.name);
  assert.deepEqual(names("The complainant Rajesh Jain met PW-3 Suresh Patil and accused No. 2, RAMESH KULKARNI at noon."), ["Rajesh Jain", "Suresh Patil", "Ramesh Kulkarni"]);
  assert.deepEqual(names("The respondent State Bank of India and the appellant Company Limited filed it."), []);
});
test("labels letters and appointments, does not read contract expiry as a death, or an issue as a denial", () => {
  const topics = text => extractFacts(doc("a", text)).dates.map(date => date.topic);
  assert.deepEqual(topics("He was appointed as a clerk on 14.05.1976."), ["service"]);
  assert.deepEqual(topics("By a letter dated 19.06.2013 it was so permitted."), ["letter"]);
  assert.notEqual(topics("The extended contract period had expired on 30.06.2007.")[0], "death");
  assert.deepEqual(conflicts(doc("a", "The dealer and the owner are jointly liable for the compensation awarded."), doc("b", "Whether the dealer and the owner are not jointly liable for the compensation awarded?")), []);
});
test("links one sum called a bill in one record and a payment in another, once", () => {
  const found = conflicts(doc("petition", "A total payment of Rs. 2,45,600/- was made to Sahyog Hospital towards the hospital bill."), doc("bill", "Total received from the claimant towards the hospital bill: Rs. 2,54,600/-"));
  assert.deepEqual(found.filter(c => c.kind === "amount").map(c => c.sides.map(side => side.value).sort()), [["₹2,45,600", "₹2,54,600"]]);
});
test("matches a denial across verb forms, and served with received", () => {
  const statement = (a, b) => conflicts(doc("a", a), doc("b", b)).filter(c => c.kind === "statement").length;
  assert.equal(statement("The driver ran away from the spot.", "The driver did not run away from the spot."), 1);
  assert.equal(statement("The notice terminating the licence was served on the defendant.", "The defendant never received any notice terminating the licence."), 1);
  assert.equal(statement("The licence was terminated without notice to the defendant.", "The licence was terminated without any notice to the defendant."), 0);
});
test("names in a form stop at the next field, and hospital, policy and signing dates are labelled", () => {
  const facts = extractFacts(doc("bill", "Patient: Mr. Anil Deshmukhe Bill No. SH/2024/7781\nDate of admission: 14/03/2024\nThe policy was valid from 01.08.2023.\nPlace: Pune\nDate: 24.06.2024"));
  assert.deepEqual(facts.names.map(fact => fact.name), ["Anil Deshmukhe"]);
  assert.deepEqual(facts.dates.map(date => date.topic), ["examination", "validity", "document"]);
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
test("court orders in one case do not contradict each other because of headings, stamps or counsel", () => {
  const order = (id, date, signed, stamp, counsel, body) => doc(id, `$~12\n* IN THE HIGH COURT OF DELHI\n+ W.P.(C) 12/2024\nThrough: ${counsel}, Advocates.\nCORAM:\nHON'BLE MR. JUSTICE A. B. RAO\nO R D E R\n% ${date}\n${body}\nA. B. RAO, J\n${signed}\nThis is a digitally signed order.\nThe Order is downloaded from the DHC Server on ${stamp} at 12:58:31`);
  const a = order("a", "20.08.2024", "AUGUST 20, 2024", "23/08/2024", "Mr. Rajeev Agarwal", "1. List on 26.09.2024."), b = order("b", "30.08.2024", "AUGUST 30, 2024", "03/09/2024", "Mr. Rajeev Aggarwal", "1. List on 26.10.2024.");
  assert.deepEqual(conflicts(a, b), []);
  const events = analyseMatter([a]).timeline();
  assert.ok(!events.some(event => event.date === "2024-08-23")); assert.equal(events.find(event => event.date === "2024-08-20").label, "Order or judgment");
  for (const event of events) for (const s of event.sources) assert.equal(a.pages[0].text.slice(s.start, s.end), s.quote);
  // The same slips in what the documents say about the case are still raised.
  const claim = (id, date, name) => doc(id, `The accident took place on ${date} near Shivaji Chowk. The deceased Mr. ${name} was riding a scooter.`);
  assert.deepEqual(conflicts(claim("c", "20.08.2023", "Rajeev Agarwal"), claim("d", "30.08.2023", "Rajeev Aggarwal")).map(c => c.kind).sort(), ["date", "name"]);
});
test("a stamp in the middle of a sentence does not break it, and a cut-off sentence is not a denial's opposite", () => {
  const text = "The shop was sealed by the\nSigning Date:11.06.2024 14:20:12\ncorporation on 12.03.2023 for unpaid tax.";
  const [fact, ...more] = extractFacts(doc("a", text)).dates;
  assert.equal(fact.iso, "2023-03-12"); assert.deepEqual(more, []); assert.equal(fact.sentence.quote, text);
  assert.deepEqual(conflicts(doc("a", "The Court repeatedly asked the petitioner to avail the appellate remedy which counsel for the petitioner"), doc("b", "The Court repeatedly asked the petitioner to avail the appellate remedy which counsel for the petitioner refused to accept.")), []);
});
