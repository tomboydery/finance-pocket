// Fictional example transactions so the app can be tried without real data.
// Every row is marked demo: true and can be removed from Settings.

const TEMPLATE = [
  // day, description, amount, account
  [1, "Salary Example Corp", 32000, "Personal"],
  [1, "Overførsel til fælleskonto", -14000, "Personal"],
  [1, "Overførsel fra Personal", 14000, "Common"],
  [2, "Husleje / boligudgift", -9500, "Common"],
  [3, "Netto", -412.5, "Common"],
  [4, "Cafe Nord", -68, "Personal"],
  [5, "Spotify", -119, "Personal"],
  [6, "DSB train ticket", -156, "Personal"],
  [8, "Føtex Food", -865.25, "Common"],
  [9, "Internet provider", -299, "Common"],
  [11, "Pizza Roma", -245, "Personal"],
  [12, "Lidl", -310.4, "Common"],
  [14, "Pharmacy", -129.95, "Personal"],
  [15, "Overførsel til opsparing", -3000, "Personal"],
  [15, "Overførsel fra Personal", 3000, "Offset"],
  [17, "Rema 1000", -540.1, "Common"],
  [19, "Cinema tickets", -220, "Personal"],
  [21, "Netto", -389.75, "Common"],
  [23, "Uber", -134, "Personal"],
  [25, "Coop 365", -702.3, "Common"],
  [26, "Bookshop", -189, "Personal"],
  [28, "Mobile subscription", -99, "Personal"],
];

/** Parsed-export rows for the three months up to and including `today`. */
export function demoExports(today = new Date()) {
  const byAccount = {};
  for (let back = 2; back >= 0; back--) {
    const d = new Date(Date.UTC(today.getFullYear(), today.getMonth() - back, 1));
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const lastDay = back === 0 ? today.getDate() : 28;
    const wobble = 1 + (back - 1) * 0.12; // spending varies a little month to month
    for (const [day, description, amount, account] of TEMPLATE) {
      if (day > lastDay) continue;
      const scaled = amount < 0 && Math.abs(amount) < 1000 ? Math.round(amount * wobble * 100) / 100 : amount;
      const date = `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      (byAccount[account] ||= []).push({ date, description, amount: scaled, balance: null, currency: "DKK" });
    }
  }
  return byAccount;
}

export const DEMO_BUDGETS = { Groceries: 2600, Dining: 400, Entertainment: 300, Transport: 350, Utilities: 450 };
