/** Mail as it leaves the server, read at the other end: a small SMTP server's side of the conversation, and Resend's. */
import { type AddressInfo, type Server, type Socket, createServer } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Mail, createMailer } from "../../../server/src/adapters/mail.ts";
import { text } from "../../../server/src/texts.ts";
import { PASSWORD, World, testConfig } from "./support.ts";

interface Letter {
  readonly from: string;
  readonly to: readonly string[];
  readonly headers: ReadonlyMap<string, string>;
  readonly text: string;
}

const quoted = (coded: string) => Buffer.from(coded.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/gi, (_all, hex: string) => String.fromCharCode(parseInt(hex, 16))), "latin1").toString("utf8");
const base64 = (coded: string) => Buffer.from(coded, "base64").toString("utf8");
/** A header's encoded words (RFC 2047) as a reader sees them. */
const words = (value: string) =>
  value.replace(/\?=\s+=\?/g, "?==?").replace(/=\?utf-8\?([bq])\?(.*?)\?=/gi, (_all, kind: string, coded: string) => (kind.toLowerCase() === "b" ? base64(coded) : quoted(coded.replace(/_/g, " "))));

function read(from: string, to: string[], raw: string): Letter {
  const gap = raw.indexOf("\r\n\r\n");
  const headers = new Map(raw.slice(0, gap).replace(/\r\n[ \t]+/g, " ").split("\r\n").map((line) => {
    const colon = line.indexOf(":");
    return [line.slice(0, colon).toLowerCase(), words(line.slice(colon + 1).trim())];
  }));
  const body = raw.slice(gap + 4);
  const coding = headers.get("content-transfer-encoding");
  const plain = coding === "base64" ? base64(body) : coding === "quoted-printable" ? quoted(body) : body;
  return { from, to, headers, text: plain.replace(/\r\n/g, "\n").trimEnd() };
}

/** As much of a mail server as one letter needs. It can also refuse every reader, or pick up and say nothing. */
class PostOffice {
  readonly letters: Letter[] = [];
  readonly logins: string[] = [];
  private readonly manner: "kind" | "refusing" | "silent";
  private readonly server: Server;
  private readonly calls = new Set<Socket>();
  private constructor(manner: PostOffice["manner"]) {
    this.manner = manner;
    this.server = createServer((socket) => this.answer(socket));
  }
  static async open(manner: PostOffice["manner"] = "kind"): Promise<PostOffice> {
    const office = new PostOffice(manner);
    await new Promise<void>((done) => office.server.listen(0, "127.0.0.1", done));
    return office;
  }
  url(login = "", query = ""): string {
    return `smtp://${login && `${login}@`}127.0.0.1:${(this.server.address() as AddressInfo).port}${query}`;
  }
  async close(): Promise<void> {
    for (const socket of this.calls) socket.destroy();
    await new Promise((done) => this.server.close(done));
  }

  private answer(socket: Socket): void {
    this.calls.add(socket.setEncoding("utf8").on("close", () => this.calls.delete(socket)).on("error", () => socket.destroy()));
    if (this.manner === "silent") return;
    const say = (line: string) => void socket.write(`${line}\r\n`);
    let [from, to, letter, heard]: [string, string[], string[] | null, string] = ["", [], null, ""];
    say("220 post.example ESMTP");
    socket.on("data", (chunk: string) => {
      const lines = (heard + chunk).split("\r\n");
      heard = lines.pop()!;
      for (const line of lines) {
        const address = /<(.*)>/.exec(line)?.[1] ?? "";
        if (letter && line === ".") {
          this.letters.push(read(from, to, letter.join("\r\n")));
          [from, to, letter] = ["", [], null];
          say("250 kept");
        } else if (letter) letter.push(line.replace(/^\./, ""));
        else if (/^EHLO /i.test(line)) say("250-post.example\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 AUTH PLAIN");
        else if (/^AUTH PLAIN /i.test(line)) {
          this.logins.push(base64(line.slice(11)));
          say("235 welcome");
        } else if (/^MAIL FROM:/i.test(line)) {
          from = address;
          say("250 go on");
        } else if (/^RCPT TO:/i.test(line) && this.manner === "refusing") say("550 no such mailbox");
        else if (/^RCPT TO:/i.test(line)) {
          to.push(address);
          say("250 go on");
        } else if (/^DATA/i.test(line)) {
          letter = [];
          say("354 end with a dot");
        } else if (/^QUIT/i.test(line)) {
          say("221 bye");
          socket.end();
        } else say("250 fine");
      }
    });
  }
}

const open: { close(): Promise<void> }[] = [];
const keep = <T extends { close(): Promise<void> }>(thing: T): T => (open.push(thing), thing);
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const thing of open.splice(0).reverse()) await thing.close();
});

/** A server whose mail goes to this post office. */
async function served(smtpUrl: string, patience?: number): Promise<World> {
  const config = testConfig({ smtpUrl, mailFrom: "MoleculeForge <no-reply@example.org>" });
  return keep(await World.open({ config, mailer: createMailer(config, patience) }));
}

describe("mail by SMTP", () => {
  it("brings a Thai sign-up its code, and later a link to a new password, whole", async () => {
    const office = keep(await PostOffice.open());
    // A login with an @, a slash and a letter outside ASCII, written into the address as the documentation of URLs asks.
    const world = await served(office.url("game%40example.org:p%40ss%2Fw%C3%B6rd"));
    const [visitor, email] = [world.visitor(), "malee@example.org"];
    expect(await visitor.post("/api/auth/signup", { handle: "มาลี", email, password: PASSWORD, lang: "TH" })).toMatchObject({ status: 200 });
    expect(office.logins).toEqual(["\0game@example.org\0p@ss/wörd"]);
    const [letter] = office.letters;
    const code = /\b\d{6}\b/.exec(letter!.text)![0];
    expect(letter).toMatchObject({ from: "no-reply@example.org", to: [email], text: text("TH", "mail", "otpBody", { code, handle: "มาลี" }).trimEnd() });
    expect([letter!.headers.get("from"), letter!.headers.get("to"), letter!.headers.get("subject")]).toEqual(["MoleculeForge <no-reply@example.org>", email, text("TH", "mail", "otpSubject", { code })]);
    expect(await visitor.post("/api/auth/verify-otp", { email, otp: code })).toMatchObject({ status: 200 });

    expect(await world.visitor().post("/api/auth/forgot-password", { email })).toMatchObject({ status: 200 });
    await world.app.idle();
    const link = /http\S+/.exec(office.letters[1]!.text)![0];
    expect(link).toMatch(/^http:\/\/localhost:8787\/#play\/reset\/[\w-]{20,}$/);
    expect(await world.visitor().post("/api/auth/reset-password", { token: link.split("/").at(-1), password: `${PASSWORD} two` })).toMatchObject({ status: 200 });
    expect(await world.visitor().post("/api/auth/signin", { identifier: email, password: `${PASSWORD} two` })).toMatchObject({ status: 200 });
  });

  it("has one reader for each letter, whatever signs the address holds", async () => {
    const office = keep(await PostOffice.open());
    const world = await served(office.url());
    const plain = ["a.b+c@example.org", "!#$%&*/=?^_`{|}~@example.org", "-@example.org", "สมชาย@example.org"];
    for (const [i, email] of plain.entries()) expect(await world.visitor().post("/api/auth/signup", { handle: `Reader-${"ABCD"[i]}`, email, password: PASSWORD }), email).toMatchObject({ status: 200 });
    expect(office.letters.map((letter) => letter.to)).toEqual(plain.map((email) => [email]));
    for (const email of ["a@example.org,b@example.org", "a@example.org\r\nBcc: b@example.org", "Ann <a@example.org>", "\"a@evil.example\"@example.org", "a@example.org;b@example.org", "list:a@example.org;"]) {
      expect(await world.visitor().post("/api/auth/signup", { handle: "Reader-X", email, password: PASSWORD }), email).toMatchObject({ status: 400, body: { error: "EMAIL_INVALID" } });
    }
    expect(office.letters).toHaveLength(plain.length);
  });

  it.each(["refusing", "silent", "gone"] as const)("says that the letter did not go out when the mail server is %s, without a long wait", async (manner) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const office = await PostOffice.open(manner === "gone" ? "kind" : manner);
    const world = await served(office.url(), 250);
    if (manner === "gone") await office.close();
    else keep(office);
    const started = Date.now();
    expect(await world.visitor().post("/api/auth/signup", { handle: "Patient-One", email: "someone@example.org", password: PASSWORD })).toMatchObject({ status: 503, body: { error: "MAIL_FAILED" } });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("lets the address of the mail server set another limit", async () => {
    const office = keep(await PostOffice.open("silent"));
    const mailer = createMailer(testConfig({ smtpUrl: office.url("", "?greetingTimeout=200") }))!;
    const started = Date.now();
    await expect(mailer.send({ to: "a@example.org", subject: "s", text: "t" })).rejects.toThrow(/greeting/i);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe("mail by Resend", () => {
  const mail: Mail = { to: "malee@example.org", subject: "รหัส 123456", text: "สวัสดี" };
  const mailer = () => createMailer(testConfig({ resendApiKey: "re_test", mailFrom: "MoleculeForge <no-reply@example.org>" }))!;

  it("hands the letter over as its API asks", async () => {
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return Response.json({ id: "1" });
    });
    await mailer().send(mail);
    const [[url, init]] = calls as [[string, RequestInit]];
    expect([url, init.method, new Headers(init.headers).get("authorization"), new Headers(init.headers).get("content-type")]).toEqual(["https://api.resend.com/emails", "POST", "Bearer re_test", "application/json"]);
    expect(JSON.parse(String(init.body))).toEqual({ from: "MoleculeForge <no-reply@example.org>", to: ["malee@example.org"], subject: "รหัส 123456", text: "สวัสดี" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  it("reports a letter it would not take", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ message: "domain not verified" }, { status: 403 }));
    await expect(mailer().send(mail)).rejects.toThrow("Resend answered 403");
  });
});
