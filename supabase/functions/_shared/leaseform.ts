// Stone Creek Apartments residential lease, built from the office's blank lease form
// ("Sample Lease_Stone Creek Apartments (blank form).pdf", Brandie Saba, Nov 2026). Wording kept as on the form;
// only the fill-in blanks are replaced. Test leases carry a TEST banner on every page.
import { PDFDocument, StandardFonts, rgb, PDFFont, PDFPage } from "npm:pdf-lib@1.17.1";

export interface Occupant { name: string; relationship?: string }
export interface LeaseData {
  unit_label: string; premises: string; bldg?: string | null; unit_no?: string | null;
  signer_name: string; lease_date: string; start_date: string; end_date: string;
  monthly_rent: number; security_deposit: number; nonrefundable_deposit: number; prorate_amount: number; termination_fee: number;
  occupants: Occupant[]; max_occupants?: number | null; kind?: string;
}
export interface SignatureInfo {
  signature_kind: string; signature_name: string; signature_image?: string | null; signed_at: string; signer_ip?: string | null;
  signer_email: string; signer_user_agent?: string | null;
  countersign_name?: string | null; countersigned_at?: string | null;
}
export interface AuditEvent { at: string; event: string; actor: string; ip?: string | null; user_agent?: string | null; detail?: string | null }

const clean = (s: unknown) => String(s ?? "").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, "-").replace(/\u2116/g, "No.").replace(/[^\x20-\x7E\u00A0-\u00FF\n]/g, "");
const money = (n: number) => "$" + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dt = (d: string) => { const [y, m, dd] = String(d).slice(0, 10).split("-").map(Number); return new Date(Date.UTC(y, m - 1, dd)); };
const longDate = (d: string) => dt(d).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });
const monthYear = (d: string) => dt(d).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
const monthName = (d: string) => dt(d).toLocaleDateString("en-US", { timeZone: "UTC", month: "long" });
const ct = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" }) + " CT";
const ONES = ["Zero","One","Two","Three","Four","Five","Six","Seven","Eight","Nine","Ten","Eleven","Twelve","Thirteen","Fourteen","Fifteen","Sixteen","Seventeen","Eighteen","Nineteen"];
const TENS = ["","","Twenty","Thirty","Forty","Fifty","Sixty","Seventy","Eighty","Ninety"];
function words(n: number): string {
  n = Math.floor(n);
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? "-" + ONES[n % 10] : "");
  if (n < 1000) return ONES[Math.floor(n / 100)] + " Hundred" + (n % 100 ? " " + words(n % 100) : "");
  if (n < 1e6) return words(Math.floor(n / 1000)) + " Thousand" + (n % 1000 ? " " + words(n % 1000) : "");
  return String(n);
}
const dollars = (n: number) => words(n) + " Dollars";

export async function sha256Hex(bytes: Uint8Array | string): Promise<string> {
  const b = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  const h = await crypto.subtle.digest("SHA-256", b as BufferSource);
  return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

type Block = { t: "h" | "p" | "i" | "init" | "occ" | "sig" | "reqinit"; s?: string; k?: string };

// The seven clauses a tenant must initial before signing a preview lease (Brian, Dec 14, 2026, 6:25 PM CT).
export const REQUIRED_INITIALS: { key: string; label: string }[] = [
  { key: "insurance", label: "Renter's insurance" },
  { key: "deposit", label: "Security deposit terms" },
  { key: "latefee", label: "Rent due date and late fee" },
  { key: "pets", label: "Pets and assistance animals" },
  { key: "smoking", label: "No smoking or vaping" },
  { key: "moveout", label: "Move-out charges and damages" },
  { key: "waiver", label: "Waiver of notice to vacate" },
];
export interface InitialRecord { key: string; label: string; initials: string; name: string; at: string }

// review = true gives the revised lease wording (Dec 14, 2026 lease review: the 6 must-fix items). Used only for
// leases written from the preview site; live keeps the office form wording.
function blocks(d: LeaseData, review = false): Block[] {
  const rent = money(d.monthly_rent), total = Number(d.monthly_rent) * 12;
  const end = longDate(d.end_date);
  const firstFull = (() => { const s = dt(d.start_date); return s.getUTCDate() === 1 ? s : new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 1)); })();
  const ff = firstFull.toISOString().slice(0, 10);
  const B: Block[] = [];
  const p = (s: string) => B.push({ t: "p", s });
  // Required tenant initial box (preview lease only; never emitted when review is false).
  const reqinit = (k: string, s: string) => { if (review) B.push({ t: "reqinit", s, k }); };
  const h = (s: string) => B.push({ t: "h", s });
  p(`This Agreement of Lease dated ${longDate(d.lease_date)} is between Stone Creek Apartments (hereinafter referred to as Lessor) and ${d.signer_name} (hereinafter referred to as Lessee). It is expressly understood that this agreement is between Lessor and Lessee for the following described premises:`);
  h("1. PREMISES DESCRIPTION AND TERMS:");
  p(`That Lessor, in consideration of the rent received herein to be paid by Lessee, agreements, and conditions hereinafter contained to be kept, performed, and observed by Lessee, does hereby let and lease unto Lessee the premises known as ${d.premises}, Slidell, Louisiana 70458 to be used and occupied by Lessee as a private residence, and for no other purpose, for the period beginning ${longDate(d.start_date)} and ending ${end}. ${review ? 'The premises shall be occupied only by the persons named in the Section entitled "Occupants" and their minor children. No more than the number of persons stated in Section 6 will reside in the premises.' : 'Only one family of related individuals may occupy the subject premises. Said individuals specifically identified in the Section hereof entitled "Occupants."'}`);
  h("2. RENEWAL:");
  p(`${review ? "If Lessee does not wish to renew, Lessee must give Lessor written notice at least thirty (30) days before the end of the lease term. If Lessee does not give this notice and stays after the term ends, Lessor may treat the lease as continuing month-to-month with a monthly rental increase of $100.00 per month, and either party may then end the month-to-month lease by written notice at least ten (10) days before the end of a month." : "If Lessee desires that this lease terminate, Lessee must give the Lessor written notice on the first day of the last month of the current lease term. Failure of Lessee to give this required notice will, at the option of Lessor, renew this lease and all it terms thereof on a month-to-month basis with a monthly rental increase of $100.00 per month."} This provision is a continuing one and will apply at the expiration of the original term and at the expiration of each subsequent term. Should Lessee elect to terminate this lease prior to end of lease term, Lessee may do so with 30 days' written notice on the first day of the month for which it applies and pay all termination fees applicable. ${review ? `If Lessee terminates the lease term prior to ${end}, Lessee owes the termination fee of ${money(d.termination_fee)} and any unpaid rent, subject to Lessor's duty to mitigate damages. The security deposit is not forfeited for ending the lease early.` : `If Lessee terminates the lease term prior to ${end}, Lessee shall forfeit the security deposit in addition to termination fee of ${money(d.termination_fee)}.`} Should Lessee fail to pay the termination fee, Lessee will be put in the collection's bureau for the remaining months of lease.`);
  if (review) p("Military service: Nothing in this lease limits the right of Lessee, or of Lessee's lawful dependents, to end this lease early under the Servicemembers Civil Relief Act (50 U.S.C. 3955) or La. R.S. 9:3261, including when Lessee enters military service or receives permanent change of station orders or deployment orders for a period of ninety (90) days or more. Lessee may do so by giving Lessor written notice and a copy of the orders, as those laws provide. No early termination fee is charged, and the security deposit is handled under Section 4, when the lease is ended this way.");
  h("3. RENT:");
  p(`This lease is made for and in consideration of the use of the premises and of covenants and agreements made herein by Lessor and Lessee, leases said premises and does herby promise to pay Lessor the rental rate of ${money(total)} (${dollars(total)}) payable in monthly installments of ${rent} (${dollars(d.monthly_rent)}) in lawful money of the United States with an additional pro-rated amount of ${money(d.prorate_amount)}. Lessee Further acknowledges that discounts, specials, and incentives are subject to change or be discontinued at the end of the lease term. ${review ? "Lessor will not increase the rent during the lease term. Before any renewal or month-to-month continuation, Lessor will give Lessee written notice of any rent change at least thirty (30) days before the current term ends." : "Rental rates are subject to increase periodically, in the event of such, Residents will be given not less than 30-day notice prior to the expiration of the current lease agreement on file."} Rental payments shall be paid at the rental office located at 400 Joseph Street, Rental Office, Slidell, Louisiana 70458.`);
  p(`Rent is due in full payment in advance on the first day of each month, at ${rent} per month. Lessee acknowledges that the rent is good for a period of one year, beginning on ${longDate(ff)}. ${review ? "If rent is not paid by the end of the fifth day of the month, a late fee of $50.00 will be charged beginning on the sixth day of the month. If rent remains unpaid on the tenth day of the month, Lessor may begin eviction proceedings. Lessee is responsible for the costs of eviction as provided in this lease." : `If rent is paid after the third day of the month, the rent will be charged ${rent} with an initial late charge of 50.00. In the event the rental payment is more than four (10) days delinquent, then eviction proceedings will begin on the 10th of delinquency. Lessee is obligated to pay all eviction costs.`} Lessee acknowledges that partial payments of rent and other charges are not accepted. Lessee also acknowledges that checks are not accepted for any delinquent payments.`);
  B.push({ t: "init" });
  p(`Lessor acknowledges that the rental pro-rate for ${monthYear(d.start_date)} is ${money(d.prorate_amount)}. Lessee acknowledges that the rental rate for ${monthName(ff)}, ${dt(ff).getUTCFullYear()} will be ${rent} and shall be ${rent} each month thereafter through ${end}${review ? ", unless the rent is changed for a renewal or month-to-month continuation after the thirty (30) days' written notice stated above in Section 3." : " if the rent is paid on or before the first day of each month as so mentioned in the previous paragraph and provided the rental rate has not increased by Lessor. Should the rental rate increase, Lessor will provide a sixty-days' notice."}`);
  reqinit("latefee", "Rent due date and late fee");
  B.push({ t: "init" });
  h("A. RETURNED CHECK CHARGE:");
  p((review ? "If a payment is returned unpaid, Lessee will pay a returned-payment fee of $25.00 or five percent (5%) of the payment amount, whichever is greater, as allowed by La. R.S. 9:2782. This provision is not a waiver of any of Lessor's other rights or remedies." : "If Lessee pays by check and said check is not honored on presentation for any reason whatsoever, and payment is returned to Stone Creek Apartments by bank for insufficient funds or other like reason will incur an additional charge of $30.00 as a penalty. This penalty provision is not to be considered a waiver or relinquishment of any of the other rights or remedies of Lessor. Lessee will have twenty-four (24) hours to pay rent in full plus late fees and NSF penalty. If Lessee presents one check which is returned unpaid, all subsequent payments shall be made by cash, certified check, or United States Postal money order."));
  h("B. FAILURE TO MAKE PAYMENT:");
  p("Upon failure by Lessee to make any payment of rent when it is due, or if the Lessee shall breach any other covenant (s), agreement (s), or condition (s) herein contained, the Lessor shall have the right to begin legal proceedings through Magistrate's Court and to take appropriate legal steps to collect all sums due from Lessee. Outstanding rents and/or fees will result in Lessor forwarding the delinquent account to a collection agency which may negatively affect Lessee's credit rating. Lessee will be responsible for any costs associated with the collections of the outstanding amount. If the premises are abandoned, deserted, or vacated, the lessor or his agents may re-enter and repossess the said premises. The Lessee shall be liable to said Lessor for all losses sustained, costs and expenses incurred, including, but not limited to legal fees, resulting from Lessee's breach of this agreement and legal actions instituted thus there from. Lessor shall also have all other legal rights and remedies otherwise available to it.");
  h("4. DEPOSITS:");
  p(`1. Security Deposit: ${money(d.security_deposit)}      2. ${review ? "Non-refundable Move-Out Fee" : "Non-refundable Deposit"}: ${money(d.nonrefundable_deposit)}`);
  h("A. SECURITY DEPOSIT:");
  p(`The security deposit collected form Lessee, which is non-interest bearing, is to be held by Lessor as security for the full and faithful performance of all the terms and conditions of this lease. This security deposit is not an advance rental and Lessee may not deduct any portion of this deposit from rent due to Lessor. This security deposit is not to be considered liquidated damages. ${review ? "The security deposit is not automatically forfeited for any reason, including a default by Lessee, early termination or eviction. Lessee does not have the right to cancel this lease and avoid his obligations thereunder by giving up the security deposit. If Lessor keeps any part of the security deposit, it may keep only what is permitted under Section 4.F and La. R.S. 9:3251, and Lessor keeps all its other rights and remedies." : "In the event of forfeiture of the security deposit due to Lessee's failure to perform all the terms and conditions of the lease fully and faithfully, Lessor retains all his other rights and remedies. Lessee does not have the right to cancel this lease and avoid his obligations there under by forfeiting the said security deposit. If Lessee is evicted for any reason whatsoever, then the Lessee forfeits the said security deposit."}`);
  p(review ? ` B. Move-out fee: Lessee will pay a one-time, non-refundable move-out fee of ${money(d.nonrefundable_deposit)} at signing, which covers routine carpet cleaning and pest treatment at move-out. This fee is not a security deposit. Any deduction from the security deposit for carpet or cleaning will be limited to cleaning needed because of damage or dirt beyond normal wear and tear. `.trim() : ` B. Lessee agrees that the ${money(d.nonrefundable_deposit)} Deposit is nonrefundable and will not be returned for any reason - but will be used for professional carpet cleaning services, and exterminating services upon move-out. `.trim());
  B.push({ t: "init" });
  p("C. Lessee should leave said leased premises returned to Lessor in as good condition as they were at the time Lessee first occupied same, subject only to normal wear and tear and after all keys are surrendered to Lessor. Lessee agrees if any item within the leased premises is damaged due to negligence on the part of the Lessee, either during occupancy or upon moving out, Lessee will be charged per the Rental Damage Charges Addendum included and a part of this lease agreement." + (review ? " [Attachment placeholder: Rental Damage Charges Addendum - attach before signing.]" : ""));
  if (review) {
    p("Move-out charge schedule: Charges at move-out are limited to reasonable costs beyond normal wear and tear, missing items and unpaid amounts owed by Lessee. The amounts are as listed in the attached Rental Damage Charges Addendum [attach before signing]: (a) general cleaning beyond normal wear: $______; (b) carpet cleaning or replacement beyond normal wear: $______; (c) stove/oven cleaning: $______; (d) refrigerator cleaning: $______; (e) other damage or missing items, at reasonable cost: $______. Lessor will offer Lessee a final walk-through at move-out. Move-out charges may be deducted from the security deposit only as Section 4.F allows.");
    reqinit("moveout", "Move-out charges and damages");
  }
  B.push({ t: "init" });
  p("D. In the event of any damages to the leased premises or equipment therein, reasonable wear and tear excepted, caused by Lessee, his family, guests or agents, Lessee agrees to pay Lessor when billed for the full amount necessary to repair or replace the damaged premises or equipment.");
  p(`E. Deductions will be made from the security deposit to reimburse Lessor for the cost of repairing any damage to the premises or equipment or the cost of replacing any of the articles or equipment that may be damaged 'beyond repair, lost or missing at the termination of the lease. Deductions will also be made to cover any unpaid amounts owed to Lessor for any such damage or loss occurring prior to termination of the lease and/or for which Lessee has been billed. If such damages or cleaning charges exceed the amount of the security deposit, Lessee agrees to pay all excess cost to Lessor. ${review ? "If the charges for damages, loss or cleaning exceed the security deposit, Lessee shall pay the excess to Lessor; the security deposit is applied only as provided in Section 4.F." : "In the event, there has been a forfeiture of the security deposit, charges for damages and cleaning shall be paid in addition to the amount of the said security deposit."}`);
  B.push({ t: "init" });
  p(review ? "F. The security deposit is not liquidated damages and is not automatically forfeited for any reason, including early termination, abandonment or eviction. Lessor may apply the deposit only to unpaid rent and other amounts Lessee owes, to the reasonable cost of repairing damage beyond normal wear and tear, and to other amounts reasonably necessary to remedy a default by Lessee, as permitted by La. R.S. 9:3251. Within one month after the lease ends, Lessor will return the security deposit to Lessee, less any amount properly kept. If any part is kept, Lessor will send Lessee an itemized statement of the amounts kept and the reasons, within one month after the tenancy ends, as provided by La. R.S. 9:3251. The deposit and any statement will be sent to the forwarding address Lessee gives at move-out. If Lessee ends the lease early, Lessee owes the early termination fee stated in this lease and any unpaid rent, subject to Lessor's duty to mitigate damages." : "F. Notwithstanding any other provisions expressed or implied herein, it is specifically understood and agreed that the entire security deposit aforesaid shall be automatically forfeited as liquidated damages should Lessee vacate or abandon the premises before the expiration of this lease, except where such abandonment occurs during the last month of the term of the lease, Lessee has paid all rent covering the entire term and either party has given the other timely written notice that this lease will not be renewed under its automatic renewal provisions covering the entire term and either party has given the other timely written notice that this lease will not be renewed under its automatic renewal provisions.");
  reqinit("deposit", "Security deposit terms");
  h("5. CONDITIONS OF PREMISES:");
  p("Lessee accepts the premises and appliances in their present condition. Failure to return completed Move-In inventory & Condition Form noting pre-existing conditions precludes the Lessee from claiming any defect in the premises existed upon Lessee's initial occupancy:");
  p("Appliances Furnished/ PROPER USAGE: Washer & Dryer Combo, Dishwasher, Refrigerator, Stove, and Microwave Oven. LESSEE ACKNOWLEDGES AND AGREES THAT THE FOLLOWING APPLIANCES WILL NOT BE USED WHILE NOONE IS HOME OR WHILE SLEEPING; DISHWASHER, STOVE, MICROWAVE, AND THE WASHING MACHINE AND DRYER. Lessee further acknowledges that the Lessee will be held financially responsible for any damages to the apartment or neighboring apartments as a result of improper use or inattentiveness while in use regardless of equipment malfunctions.");
  B.push({ t: "init" });
  h("6. Occupants:");
  p(review ? "The leased premises shall be occupied only by the person(s) named below and their minor children:" : "The leased premises shall be occupied by the following person(s) only:");
  B.push({ t: "occ" });
  p(`No more than ${d.max_occupants ?? Math.max(1, d.occupants.length)} person(s) will reside in the residence. Lessee agrees to maintain the premises in a good, clean condition, excepting reasonable wear and tear, and make no alterations or additions to the interior or exterior of the premises thereon without the written consent of Lessor.`);
  h("7. PETS:");
  p(`No pets (no animal, fowl, fish, reptile, and/or pet of any kind) shall be kept on or about the premises, for any amount of time, without obtaining the prior written consent and meeting the requirements of the Lessor. This includes visiting or temporary pet-sitting or family pets not previously approved in writing. Such consent if granted shall be revocable at Lessor's option upon giving a 30-day written notice. In the event laws are passed or permission is granted to have an animal or pet, a non-refundable Registration Fee in the amount of $300.00 per pet${review ? "" : " or service animal"} shall be required prior to the housing of the pet${review ? "" : " or service animal"}, along with additional monthly rent of $20.00 (Waived) and the signing of Lessor's Pet/Animal Agreement. Pets/Animals are limited to two (2) per leased premises. All Pets/Animals must be under twenty-five (25) pounds and of a non-violent breed to be authorized for housing.`);
  if (review) p("Assistance animals: An assistance animal needed by a person with a disability is not a pet. No pet fee, pet deposit, pet rent or registration fee will be charged for an approved assistance animal. Lessee remains responsible for any damage caused by the animal beyond normal wear and tear. Requests for an assistance animal or other reasonable accommodation may be made to the rental office.");
  p("Lessor reserves the right to evict any pet/animal due to excessive barking, destruction of property, or violent behavior. Lessee shall only walk dogs off the property. Lessee is required to not allow pets to relieve themselves in parking lots, walkways, balconies, play, or community areas. Lessee agrees to clean up after any pet related accidents immediately. Venomous and non-venomous lizards, snakes, scorpions, tarantulas and other spiders, wildlife and rodents are strictly prohibited.");
  p(review ? "Lessee acknowledges Section 7. PETS. Any approved pet or assistance animal is listed in the attached Pet/Animal Agreement or accommodation approval. Addendum attached and made a part of this lease agreement. [Attachment placeholder: Pet/Animal Agreement - attach before signing if applicable.]" : "Lessee acknowledges the section \"7. PETS\" and confirms that a pet or service animal will not reside in the leased premises. Addendum attached and made a part of this lease agreement.");
  reqinit("pets", "Pets and assistance animals");
  B.push({ t: "init" });
  h("8. GARBAGE SERVICE & UTILITIES:");
  p("Water/Sewer services will be provided by the Lessor. All other utilities are the responsibility of the Lessee. The Lessor will provide an on-site trash dumpster for garbage services. It is the Lessees responsibility to transport garbage to and place inside the on-site dumpster and compact.");
  p("City of Slidell: 646-4309 and Cleco: 1-800-622-6537");
  p("Please be advised: Failure to transfer the electricity out of the company name in the time frame allotted will result in addition handling fee of $50.00 each month up to 3 months: furthermore if the electricity is not transferred out of our company name after 3 months it will constitute a breach of agreement and could result in addition fines up to $100.00 per occurrent / month or the termination of the lease agreement.");
  h("9. SUBLEASE:");
  p("Lessee is not permitted to post any \"FOR RENT\" signs, rent, sublet or grant use or possession of the leased premises without the written consent of Lessor and then only in accordance with this lease.");
  h("10. NON-PAYMENT OF RENT:");
  p(review ? "Failure to pay the rent or any other charges arising under this lease promptly as stipulated may result in eviction. If Lessee fails to pay rent or other charges when due, or breaks any other term of this lease, Lessor may end the lease and seek possession of the premises through eviction proceedings in court, subject to Section 21. Lessee is obligated to pay the costs of eviction as provided in this lease." : "Failure to pay the rent or any other charges arising under this lease promptly as stipulated, may result in eviction. Similarly, in the event of any such default Lessor retains the option to cancel / non-renewal the lease and obtain possession of the premises by either giving Lessee written notice of non-renewal or pursuing with evictions with or without notice. In the event of such cancellation and eviction, Lessee is obligate to pay any evictions.");
  h("11. OTHER VIOLATIONS & NUISANCES:");
  p("Should the Lessee at any time violate any of the conditions of this lease, other than the conditions provided for in the immediately preceding paragraphs under the heading \"Default and Abandonment\" or should the Lessee discontinue the use of the premises for the purposes for which they are rented or fail to maintain a standard of behavior consistent with the consideration necessary to provide reasonable safety, peace and quiet to the community, such as by engaging in any unlawful or immoral activities, or failure to abide by the rules and regulations as specified below, and should such violation either continue for a period of five days after written notice has been given Lessee (such notice may be posted on Lessee's door) or should such violation occur again after written notice to cease and desist from such activity or disturbance, then Lessee shall be ipso facto in default and Lessor shall have the option to demand the rent for the whole unexpired term of the lease which shall at once become due and exigent or to immediately cancel this lease and obtain possession of the premises by giving Lessee written notice to vacate the premises in accordance with the provisions of Articles 4701-4705 of the Louisiana Code of Civil Procedure.");
  h("12. RULES & REGULATIONS:");
  p("Lessee acknowledges receipt of a copy of the Community Rules and Regulations which are on a separate form and included in part in this lease under Section twenty-three (23) to and forms a part of this lease. Lessee agrees to comply with all such rules and regulations and with all reasonable rules and regulation hereafter adopted by the Lessor and mailed or delivered to Lessee." + (review ? " [Attachment placeholder: Community Rules and Regulations - attach before signing.]" : ""));
  h("13. WARRANTY:");
  p(review ? "Lessor warrants that the leased premises are in good condition. Lessor will make all repairs needed to keep the premises in a condition suitable for use as a residence, except repairs made necessary by the fault or neglect of Lessee, occupants or guests, which Lessee will pay for regardless of cost. Lessee is responsible for minor inside upkeep costing $100.00 or less, such as light bulbs, smoke detector batteries and air-conditioning filters (see Section 22). Repairs to the building, roof, plumbing, electrical, heating and air-conditioning systems remain Lessor's responsibility unless caused by Lessee, occupants or guests. Lessee will keep the premises clean and return them at the end of the lease in the same condition as at move-in, normal wear and tear excepted. Lessee will promptly tell Lessor in writing of any needed repair." : "Lessor warrants that the leased premises are in good condition. Lessee accepts them in such condition and agrees to keep them in such condition during the term of the lease and at his expense and to return them to Lessor in the same or better condition at the termination of the lease, normal decay, wear, and tear excepted.");
  h("14. OCCUPANCY:");
  p("Should Lessee be unable to obtain occupancy on the date of the beginning of the lease due to causes beyond control of Lessor, this lease shall not be affected thereby, but Lessee shall owe rent beginning only with the day on which he can obtain possession.");
  p("Should the property be destroyed or materially damaged to render it wholly unfit for occupancy by fire or other unforeseen event not due to any fault or neglect of Lessee, then Lessee shall be entitled to a credit for the unexpired term of the lease. However, Lessee shall not be entitled to a reduction of the monthly rent or cancellation of this lease because of a temporary failure of utilities, heat, or air conditioning.");
  h("15. ADDITIONS & ALTERATIONS:");
  p("Lessor shall be allowed to make any additions or alterations to the premises without permission of the Lessee. Lessor or his employees shall have the right to enter the premises for making repairs necessary to the preservation of the property. Any additions made to the property by the Lessee shall become the property of Lessor at the termination of this lease unless otherwise stipulated herein.");
  p("No holes shall be drilled in the walls, woodwork, or floors and no antenna installations are permitted. No painting or papering of walls is permitted without prior written permission from Lessor. No alterations or changes to the rental unit are permitted without prior written permission from the Lessor. This includes changing the door locks or dead bolts.");
  p("No water beds. No foil in windows. Hurricane tape is not allowed to stay in windows after danger ceases. No junk cars or auto parts. No work to be done on any vehicles in the parking lot except for changing of flat tires which must be performed within 2 hours of flat.");
  h("16. LIABILITY:");
  p("If any employee of Lessor renders any other services (such as parking, washing or delivery of automobiles, handling of furniture or other articles, cleaning the rented premises, package delivery or any other service) for or at the request of resident, his family, employees, or guests then, for the purpose of such service, such employees shall be deemed the servant of Lessee, regardless of whether or not payment is arranged for such service, and Lessee agrees to relieve Lessor and hold Lessor harmless from any and all liability in connection with such services. Stone Creek Apartments and affiliates do not offer or advertise or provide security services.");
  h("17.");
  p(`The Lessor shall not be liable to Lessee, or to Lessee's employees, patrons, and visitors, or to any other person for any damage to person or property caused by any act, omission or neglect of Lessee or any other tenant of said demised premises, and Lessee agrees to hold Lessor harmless from all claims for any such damage, whether the injury occurs on or off the leased premises, ${review ? "Lessee is responsible for damage caused by Lessee, occupants or guests. Lessor is responsible for maintaining the premises as required by Louisiana law, including repairing defects that seriously affect health or safety, and for damage caused by Lessor's own negligence or fault. Lessee should promptly tell Lessor in writing about any needed repair or defect. Nothing in this lease limits Lessor's liability for physical injury, or for intentional or gross fault, or any other liability that cannot be limited under Louisiana law. Lessor does not insure Lessee's belongings, and Lessee is encouraged to carry renter's insurance." : "Lessee also assumes responsibility for the condition of the premises. Subsequently, Lessor will not be responsible for damage to Lessor's personal belongings, effects or contents in the unit, this includes damages caused by leaks of any kind, including roof leaks, bursting of pipes by freezing or otherwise, or any vices or defects of the leased property, or the consequences thereof. Lessee is hereby urged to obtain renters insurance for personal belongings."} Lessee will become responsible for any damage resulting to Lessor or other parties, resulting in incident, accident, negligence or violating the written lease contract. Lessee further agrees not to use or permit the use of alcoholic beverages in the front yard of the subject premise.`);
  B.push({ t: "init" });
  h("SIGNS & RIGHT OF ENTRY:");
  p("Lessor reserves the right to post on the premises \"For Sale\" or \"For Rent\" signs always. Lessee will allow parties authorized by Lessor and with the presence of the Lessor to visit the premises at reasonable hours in view of buying said property or in view of renting for 30 days prior to the expiration of this lease. Lessee will also permit Lessor to have access to the premises for inspection at reasonable intervals between the hours of 8:00 a.m. to 5:00 p.m. Residents shall not display any signs, lights, or advertising. Radio and television antennas on apartment buildings or the grounds are prohibited, and no satellite dishes are permitted. Lessee acknowledges the Lessors Right of-Entry in the event of the following:");
  p("1. In the event of an Emergency the Lessor and/or the Lessor's Agent may enter the leased premises without notice to or consent from the Lessee. Lessor will use his or her own key to gain access, whether the Lessee is home or not should an emergency occur. Please Note: An Event of Emergency is basically, any situation where an event is causing damage and will continue to cause damage if not dealt with immediately can be considered an emergency. Water and Smoke coming from inside the Leased premises, as well as Smoke Detector alarms are also considered as an emergency. Suspicion of a violent crime occurring in the leased premises are also consider an Event of Emergency.");
  p("2. Once a maintenance request has been made and/or submitted in writing to the Lessor, the Lessor and/or Lessor's Agent may enter the unit without further notice to make the necessary repairs. Appointments for requested maintenance will not be made.");
  p("3. The Lessor will issue a 24-hour notice with date and time frame for non-emergencies and/or non-requested maintenance and other service where applicable such as general unit and maintenance inspections.");
  h("18. ATTORNEY'S FEES:");
  p((review ? "If Lessor hires an attorney to enforce this lease and prevails, Lessee will pay Lessor's reasonable attorney's fees and court costs, to the extent allowed by Louisiana law." : "Lessee further agrees that if an attorney is employed to protect any rights of the Lessor hereunder, Lessee will pay the fee of such attorney. Such fee is hereby fixed at 25% (twenty-five percent) of the amount claims or a minimum of $250.00, whichever is greater.") + " Lessee further agrees to pay all court costs and sheriff's charges if any notice costs are charged by Lessor.");
  h("19. OTHER:");
  p("The failure of Lessor to insist upon the strict performance of the terms, covenants, agreements, and conditions hereby contained, or any of them, shall not constitute or be construed as a waiver or relinquishment of the Lessor's right thereafter to enforce any such terms, covenant, agreement, and condition, but the same shall continue in full force and effect.");
  p("It is understood that the terms \"Lessor\" and \"Lessee\" are used in this agreement, and they shall include the plural and shall apply to persons both male and female. All obligations of Lessee are several and in solidi.");
  p("This lease, whether recorded, shall be junior and subordinate to any mortgage hereafter placed by the Lessor on the entire property of which the leased premises form a part.");
  p("A temporary visitor is one who inhabits the property for no more than five (5) days. (Office should be notified if a longer stay is expected.)");
  h("20. NATURAL DISASTERS:");
  p(`${review ? "If the premises are lost or totally destroyed by fire, flood, hurricane or other event not caused by Lessee, the lease ends and neither party owes the other damages, and Lessee will receive a credit for rent paid for the unused part of the term. If the premises are partially destroyed or their use is substantially impaired through no fault of Lessee, Lessee may, as provided by Louisiana law, obtain a reduction of rent or end the lease, whichever fits the circumstances. Lessee will have reasonable access to remove belongings, subject to safety instructions from authorities. If the lease ends because the premises are lost or destroyed, Lessee will have" : "In the event of an act of nature, such as a hurricane, tropical storm, tornado, snowstorm or any other event such as a fire, flood or hailstorm, Management reserves the right to void all lease agreements. If the property sustains any damage whatsoever, even if your individual apartment is not damaged, Management reserves the right to terminate your lease agreement immediately. If Management terminates your lease agreement, you will have"} two (2) weeks or fourteen (14) days from the date of the damage to remove your belongings from the property. If the State of Louisiana or the Parish of St. Tammany has been officially closed, the Resident shall have two (2) weeks or fourteen (14) days from the date that the area has been officially reopened to remove all belongings from the property. ${review ? "Lessee must remove all belongings from the property." : "No tenant shall be entitled to a refund of a security deposit unless all belongings have been removed from the property."} This includes all damaged property (furniture, clothing, food, etc.) If Resident does not remove property in the time frame listed above; Resident agrees that Management or any authorized representative, contractor or adjuster has the right to enter the leased unit during this time-period to assess, repair or prevent further damage. Resident acknowledges that this serves as sole notice for procedures during disaster situations.`);
  B.push({ t: "init" });
  h("21. WAIVER OF NOTICE:");
  p(review ? "WAIVER OF NOTICE TO VACATE. Lessee expressly waives the written five-day notice to vacate required by Louisiana Code of Civil Procedure Article 4701. After Lessee's right to occupy ends for any reason, Lessor may immediately file eviction proceedings as provided by law. This waiver does not affect any right Lessee has under Louisiana law that cannot be waived, including the Servicemembers Civil Relief Act and La. R.S. 9:3261, 9:3261.1 and 9:3261.2." : "Upon termination of the right of occupancy for any reason, Lessee hereby expressly waives notice to vacate the premises prior to institution of eviction proceedings in accordance with La. CCP Article 4701 and La. CC Article 2713.");
  reqinit("waiver", "Waiver of notice to vacate");
  h("22. INSURANCE AND INDEMNIFICATION:");
  p(`Owner makes no representations or warranties that its facility is suitable for whatever Lessee chooses to store in its leased premises, and Lessee acknowledges and warrants that it has inspected the leased premises and is fully satisfied with its condition and suitability. OWNER CARRIES NO INSURANCE TO COVER THE LOSS OF LESSEE'S PROPERTY, AND IF LESSEE WANTS SUCH PROTECTION, THEN LESSEE MUST OBTAIN SUCH INSURANCE AT LESSEE'S COST, INDEPENDENTLY. Lessee further warrants that he/she will use the leased space in a responsible, safe and prudent manner, and agrees and obligates him/herself to defend, indemnify, and hold Owner, his agents, employees, partners, successors and assigns, harmless and free from any claims, demands, actions, damages, interest, attorney's fees and costs of every kind or nature, that are hereafter made or brought by any person or entity whatever as a result of or arising out of Lessee's use of in or on the leased premise or facility. Occupants agree to indemnify, hold harmless and defend Owner from all claims, demands, actions, or causes of action (including attorney's fees and all cost) that are hereinafter brought by others arising out Occupants' use of the premises and common areas, ${review ? "except claims caused by Owner's own negligence or fault. Nothing in this lease limits Owner's liability for physical injury, or for intentional or gross fault, or any other liability that cannot be limited under Louisiana law." : "including claims for Owner's active or passive negligence."} Lessee acknowledges that Lessor does not provide: Hazard, Liability, Contents, Flood, or any other type of insurance coverage for the benefit of Lessee. More specifically, Lessee is required to maintain contents coverage on all personal belongings brought onto the premises by Lessee. Lessor retains all his other rights and remedies.`);
  p("23. Lessee agrees to get a renter's policy in case of fire, flood and or any act of nature the renter's policy must name Cypress Developers as additionally insured.");
  reqinit("insurance", "Renter's insurance");
  h("22. OTHER CONDITIONS");
  const oc = [
    "Lessee agrees to maintain the entire property in good, clean, neat, and orderly condition. This includes the insides of the residence and the surrounding land.",
    "Any plumbing or A/C Problems that are caused by Lessee's neglect will be the responsibility of Lessee to pay for any service calls, repairs and/or damages.",
    "Lessees are expected to change A/C Filter at least once a month- filters can be picked up at the rental office- if management finds the filter is not being changed - we reserve the right to enter the unit at any point with in regular business hours to change the filler.",
    "No Loud music is to come from Lessee's rental unit or vehicle(s).",
    "Only two (2) working cars per apartment are allowed on the premises. Parking is not assigned. Please be courteous and make sure you do not cross the lines. Additional parking for visitors is available at the office parking lot.",
    "Quite time on the property is from 8:00PM to 8:00AM",
    "Lessee agrees to maintain yard, patio/balcony in good condition and free of clutter.",
    "Trash is to be placed in the on-site trash compactor.",
    "Lessee agrees to get a renter's policy in case of fire, flood and or any act of nature the renter's policy must name Cypress Developers as additionally insured.",
    "Pest control will be the responsibility of the Lessor. Lessee agrees to admit an exterminator of Lessor's choice on the first Friday of every month to spray the interior of the premises.",
    "Lessee agrees that appliances and mini blinds belong to the Lessor.",
    "Lessee is responsible for the acts of their guest(s). Any guest causing damage to the units or the property will not be allowed back onto the property.",
    review ? "No smoking or vaping is permitted inside the leased premises or in the common areas of the building. The term \"smoking\" means inhaling, exhaling, breathing, or carrying any lighted cigar, cigarette, or other tobacco product or similar lighted product, and \"vaping\" means using any electronic cigarette, vape pen or similar device, in any manner or in any form." : "Smoking is not permitted inside of the Leased Premises. The term \"smoking\" means inhaling, exhaling, breathing, or carrying any lighted cigar, cigarette, or other tobacco product or similar lighted product in any manner of in any form.",
    review ? "Lessee acknowledges receipt of the Smoking Addendum attached to and made part of this lease agreement. [Attachment placeholder: Smoking Addendum - attach before signing.]" : "Lessee acknowledges receipt of the Smoking Addendum attached to and made part of this lease agreement.",
    "Lessee agrees to abide by the Community Rules and Regulations that are attached and made part of this lease agreement.",
    review ? "Lessee acknowledges receipt of the Rental Damage Charges Addendum attached to and made part of this lease agreement. [Attachment placeholder: Rental Damage Charges Addendum - attach before signing.]" : "Lessee acknowledges receipt of the Rental Damage Charges Addendum attached to and made part of this lease agreement.",
    review ? "Lessee acknowledges receipt of Move-In inventory & Move-Out Condition Addendum attached to and made part of this lease agreement. [Attachment placeholder: Move-In Inventory & Move-Out Condition Addendum - attach before signing.]" : "Lessee acknowledges receipt of Move-In inventory & Move-Out Condition Addendum attached to and made part of this lease agreement.",
    "Both parties agree that this lease agreement supersedes any prior lease written between the parties mentioned on page.",
    "Please be mindful of others while using the gym or other community amenities, help us to keep the area clean and safe.",
    "Children are not allowed to roam the community and must have adult supervision- Children shall not be allowed in the gym without an adult/ parent or guardian presents.",
    "Pets must be on a leash when walking the grounds; Residents are responsible for damages caused by pets and must pick up behind them.",
  ];
  oc.forEach((s, i) => {
    B.push({ t: "i", s: `${i + 1}. ${s}` });
    if (review && s.startsWith("Lessee acknowledges receipt of the Smoking Addendum")) reqinit("smoking", "No smoking or vaping");
  });
  if (review) p("Attachments (attach each before signing): [ ] Community Rules and Regulations  [ ] Smoking Addendum  [ ] Rental Damage Charges Addendum  [ ] Move-In Inventory & Move-Out Condition Addendum  [ ] Pet/Animal Agreement or accommodation approval (if applicable). Each attached document is part of this lease.");
  B.push({ t: "sig" });
  return B;
}

export function leaseText(d: LeaseData, review = false): string {
  return blocks(d, review).map((b) => b.s ?? "").join("\n");
}

export async function buildLeasePdf(d: LeaseData, opts: { requiredInitials?: InitialRecord[] | null; review?: boolean; test: boolean; docId: string; signature?: SignatureInfo | null; audit?: AuditEvent[]; docHash?: string | null }): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  const bold = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const ital = await pdf.embedFont(StandardFonts.TimesRomanItalic);
  const script = await pdf.embedFont(StandardFonts.TimesRomanBoldItalic);
  const W = 612, H = 792, M = 58, size = 9.6, lh = 12.4;
  const ink = rgb(0.08, 0.08, 0.1), grey = rgb(0.38, 0.38, 0.4), red = rgb(0.72, 0.1, 0.1);
  const pages: PDFPage[] = [];
  let page!: PDFPage, y = 0;
  const newPage = () => {
    page = pdf.addPage([W, H]); pages.push(page);
    if (opts.test) {
      page.drawRectangle({ x: 0, y: H - 26, width: W, height: 26, color: rgb(1, 0.93, 0.93) });
      page.drawText("TEST LEASE - DUMMY TENANT - NOT A BINDING LEASE", { x: M, y: H - 17, size: 9.5, font: bold, color: red });
    }
    page.drawText(clean(`Stone Creek Apartments  |  ${d.unit_label}  |  Lease ${opts.docId.slice(0, 8)}`), { x: M, y: 26, size: 7.5, font, color: grey });
    y = H - (opts.test ? 48 : 52);
    if (pages.length === 1) {
      const title = "RESIDENTIAL LEASE AGREEMENT";
      page.drawText(title, { x: (W - bold.widthOfTextAtSize(title, 15)) / 2, y, size: 15, font: bold, color: ink });
      const un = clean(`Lease Unit No.: ${d.unit_label}${d.kind === "renewal" ? "   (Renewal)" : ""}`);
      page.drawText(un, { x: W - M - bold.widthOfTextAtSize(un, 10), y: y - 16, size: 10, font: bold, color: ink });
      y -= 36;
    }
  };
  const need = (h: number) => { if (y - h < 48) newPage(); };
  const wrap = (text: string, f: PDFFont, sz: number, maxW: number) => {
    const out: string[] = []; let cur = "";
    for (const w of clean(text).split(/\s+/)) { const t = cur ? cur + " " + w : w; if (f.widthOfTextAtSize(t, sz) > maxW && cur) { out.push(cur); cur = w; } else cur = t; }
    if (cur) out.push(cur); return out;
  };
  const para = (text: string, o: { f?: PDFFont; indent?: number; after?: number } = {}) => {
    const f = o.f ?? font, ind = o.indent ?? 0;
    for (const ln of wrap(text, f, size, W - 2 * M - ind)) { need(lh); page.drawText(ln, { x: M + ind, y, size, font: f, color: ink }); y -= lh; }
    y -= o.after ?? 5;
  };
  newPage();
  let initials = 0;
  for (const b of blocks(d, opts.review === true)) {
    if (b.t === "h") { need(lh * 2); y -= 2; para(b.s!, { f: bold, after: 3 }); }
    else if (b.t === "p") para(b.s!);
    else if (b.t === "i") para(b.s!, { indent: 16, after: 3 });
    else if (b.t === "init") {
      initials++;
      need(16);
      const label = opts.signature ? `Initial: ${initialsOf(opts.signature.signature_name)}` : "Initial: ________";
      page.drawText(clean(label), { x: W - M - 110, y, size: 9, font: opts.signature ? script : font, color: ink });
      y -= 16;
    } else if (b.t === "reqinit") {
      // Required tenant initial box (preview lease only). Shows the recorded initial, who and when once signed.
      const rec = (opts.requiredInitials ?? []).find((r) => r.key === b.k);
      need(20);
      const bx = M + 4, bw = 46, bh = 15;
      page.drawRectangle({ x: bx, y: y - 4, width: bw, height: bh, borderColor: rgb(0.2, 0.2, 0.3), borderWidth: 0.8 });
      if (rec) {
        const t = clean(rec.initials);
        page.drawText(t, { x: bx + (bw - script.widthOfTextAtSize(t, 11)) / 2, y: y, size: 11, font: script, color: ink });
      }
      const lab = clean(`Lessee initials - required: ${b.s}${rec ? "   " + rec.name + ", " + ct(rec.at) : ""}`);
      page.drawText(lab, { x: bx + bw + 8, y: y, size: 8.5, font: bold, color: ink });
      y -= 20;
    } else if (b.t === "occ") {
      need(16 * (d.occupants.length + 2));
      page.drawText("Name", { x: M + 20, y, size, font: bold }); page.drawText("Relationship to Lessee", { x: M + 280, y, size, font: bold }); y -= lh + 2;
      const occ = d.occupants.length ? d.occupants : [{ name: d.signer_name, relationship: "Lessee" }];
      for (const o of occ) { page.drawText(clean(o.name), { x: M + 20, y, size, font }); page.drawText(clean(o.relationship || ""), { x: M + 280, y, size, font }); y -= lh; }
      y -= 6;
    } else if (b.t === "sig") {
      need(230);
      y -= 8;
      const head = clean(`READ YOUR LEASE BEFORE SIGNING.        BLDG ${d.bldg || "____"}  Unit ${d.unit_no || "____"}`);
      page.drawText(head, { x: (W - bold.widthOfTextAtSize(head, 10)) / 2, y, size: 10, font: bold }); y -= 20;
      const ld = dt(d.lease_date);
      para(`Executed in duplicate in Slidell, Louisiana. This ${ld.getUTCDate()} day of ${monthName(d.lease_date)} ${ld.getUTCFullYear()}.`);
      y -= 6;
      const sig = opts.signature;
      // Lessee signature
      if (sig) {
        if (sig.signature_kind === "drawn" && sig.signature_image) {
          try { const raw = sig.signature_image.includes(",") ? sig.signature_image.split(",")[1] : sig.signature_image; const bin = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)); const png = await pdf.embedPng(bin); const sc = Math.min(200 / png.width, 38 / png.height); page.drawImage(png, { x: M + 30, y: y - 6, width: png.width * sc, height: png.height * sc }); } catch { /* fall back to typed */ page.drawText(clean(sig.signature_name), { x: M + 30, y, size: 15, font: script }); }
        } else page.drawText(clean(sig.signature_name), { x: M + 30, y, size: 15, font: script });
      }
      page.drawLine({ start: { x: M + 20, y: y - 8 }, end: { x: M + 280, y: y - 8 }, thickness: 0.7 });
      page.drawText(clean(`Lessee: ${d.signer_name}`), { x: M + 20, y: y - 20, size: 9, font });
      if (sig) page.drawText(clean(`Signed electronically ${ct(sig.signed_at)}`), { x: M + 20, y: y - 31, size: 8, font, color: grey });
      y -= 56;
      // Lessor signature
      if (sig?.countersigned_at && sig.countersign_name) {
        page.drawText(clean(sig.countersign_name), { x: M + 30, y, size: 15, font: script });
      }
      page.drawLine({ start: { x: M + 20, y: y - 8 }, end: { x: M + 280, y: y - 8 }, thickness: 0.7 });
      page.drawText("Lessor Agent, Stone Creek Apartments", { x: M + 20, y: y - 20, size: 9, font });
      if (sig?.countersigned_at) page.drawText(clean(`Countersigned electronically ${ct(sig.countersigned_at)}`), { x: M + 20, y: y - 31, size: 8, font, color: grey });
      page.drawText("Office Phone: (985) 781-0149", { x: M + 310, y: y - 20, size: 9, font });
      y -= 50;
      para("Note to Lessee: Once this lease is fully executed, Lessee will receive a copy of executed Lease. Any additional copies of said Lease provided by Stone Creek Apartments to Lessee will have a $25.00 copying fee.", { f: ital });
    }
  }

  // signature certificate + audit trail
  if (opts.signature) {
    newPage();
    const s = opts.signature;
    page.drawText("Electronic Signature Certificate and Audit Trail", { x: M, y, size: 14, font: bold }); y -= 22;
    const rows: [string, string][] = [
      ["Lease", `${d.unit_label} - ${d.signer_name}${opts.test ? " (TEST)" : ""}`],
      ["Lease record", opts.docId],
      ["Lease term", `${longDate(d.start_date)} to ${longDate(d.end_date)}`],
      ["Document fingerprint (SHA-256)", opts.docHash ?? ""],
      ["Signer", `${s.signature_name} <${s.signer_email}>`],
      ["Signature type", s.signature_kind === "drawn" ? "Drawn signature" : "Typed signature"],
      ["Signed at", ct(s.signed_at)],
      ["Signer IP address", s.signer_ip ?? ""],
      ["Signer browser", (s.signer_user_agent ?? "").slice(0, 110)],
      ["Consent", "Signer agreed to sign electronically and to do business electronically (Louisiana UETA, La. R.S. 9:2601 et seq.)"],
    ];
    if (s.countersigned_at) rows.push(["Lessor countersigned", `${s.countersign_name ?? ""}, ${ct(s.countersigned_at)}`]);
    if (opts.review === true) {
      for (const r of REQUIRED_INITIALS) {
        const rec = (opts.requiredInitials ?? []).find((x) => x.key === r.key);
        rows.push(["Required initial", rec ? `${r.label}: "${rec.initials}" by ${rec.name}, ${ct(rec.at)}` : `${r.label}: not recorded`]);
      }
    }
    for (const [k, v] of rows) {
      const lines = wrap(v, font, 9, W - 2 * M - 150);
      need(12 * lines.length);
      page.drawText(clean(k), { x: M, y, size: 9, font: bold });
      lines.forEach((ln, i) => page.drawText(ln, { x: M + 150, y: y - i * 11, size: 9, font }));
      y -= Math.max(1, lines.length) * 11 + 5;
    }
    y -= 8;
    page.drawText("Audit trail", { x: M, y, size: 11, font: bold }); y -= 16;
    for (const e of opts.audit ?? []) {
      const line = `${ct(e.at)}  |  ${e.event}  |  ${e.actor}${e.ip ? "  |  IP " + e.ip : ""}${e.detail ? "  |  " + e.detail : ""}`;
      for (const ln of wrap(line, font, 8, W - 2 * M)) { need(11); page.drawText(ln, { x: M, y, size: 8, font }); y -= 10.5; }
      y -= 2;
    }
  }
  const n = pages.length;
  pages.forEach((pg, i) => { const t = `Page ${i + 1} of ${n}`; pg.drawText(t, { x: W - M - font.widthOfTextAtSize(t, 7.5), y: 26, size: 7.5, font, color: grey }); });
  pdf.setTitle(clean(`Stone Creek lease - ${d.unit_label} - ${d.signer_name}${opts.test ? " (TEST)" : ""}`));
  pdf.setProducer("Stone Creek Apartments staff site");
  return await pdf.save();
}

function initialsOf(name: string): string {
  return clean(name).split(/\s+/).filter(Boolean).map((w) => w[0].toUpperCase()).join("");
}
