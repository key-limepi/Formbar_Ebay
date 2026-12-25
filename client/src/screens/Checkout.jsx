// Checkout, like the Wii Shop Channel's purchase screen: the items, the digipogs needed and
// what's left, then Back / your digipogs / Buy. After paying, a "Download complete" style screen.
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { api } from "../lib/api.js";
import { cover, fmt, pogs } from "../lib/format.js";
import { go } from "../lib/router.js";
import { play } from "../lib/sound.js";
import { useApp } from "../lib/store.jsx";
import { Art, ListingTitle, Points, RollingNumber, Spinner } from "../ui/bits.jsx";
import { errorDialog, pinPad, progress } from "../ui/dialogs.jsx";
import { stagger } from "../ui/listing.jsx";
import { DoneMark } from "../lib/flows.jsx";
import { PageHead } from "../shell/Shell.jsx";
import ErrorScreen from "./ErrorScreen.jsx";

// The promo code stays while the shopper moves between checkouts, until removed or no longer valid.
let savedPromo = "";

const rowIn = { hidden: { opacity: 0, x: 40 }, show: { opacity: 1, x: 0, transition: { type: "spring", stiffness: 260, damping: 24 } } };

export default function Checkout({ parts }) {
    const { digipogs, refreshMe, setMe } = useApp();
    const target = (parts[0] === "buy" || parts[0] === "pay") && Number(parts[1]) > 0 ? { mode: parts[0], listingId: Number(parts[1]) } : { mode: "cart" };
    const backTo = target.mode === "cart" ? "#/cart" : `#/listing/${target.listingId}`;
    const [q, setQ] = useState(null);
    const [error, setError] = useState(null);
    const [promoError, setPromoError] = useState("");
    const [code, setCode] = useState("");
    const [doneInfo, setDoneInfo] = useState(null);
    const key = parts.join("/");

    const load = async (promoCode) => {
        try {
            const quote = await api("POST", "/checkout/quote", { ...target, promoCode });
            if (promoCode && promoCode !== savedPromo && quote.promo) play("codeOk");
            setQ(quote);
            setPromoError("");
            savedPromo = promoCode;
        } catch (err) {
            if (!promoCode) return setError(err);
            // A promo code that doesn't work shouldn't block the checkout: drop it and say why.
            setPromoError(err.message);
            savedPromo = "";
            setQ(await api("POST", "/checkout/quote", target).catch((e) => (setError(e), null)));
        }
    };
    useEffect(() => {
        load(savedPromo);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);

    if (error) return <ErrorScreen error={error} />;
    if (doneInfo) return <OrderDone {...doneInfo} />;
    if (!q)
        return (
            <>
                <PageHead title="Checkout" />
                <main id="view">
                    <Spinner />
                </main>
            </>
        );

    const count = q.items.length;
    const after = digipogs - q.total;
    const short = after < 0;
    const kind = (i) => (target.mode === "pay" ? (i.type === "auction" ? "Auction you won" : i.type === "trade" ? "Trade accepted" : "Offer accepted") : i.type === "auction" ? "Auction Buy It Now" : "Buy It Now");

    const placeOrder = async () => {
        const pin = await pinPad(`Pay ${pogs(q.total)} for ${count} item${count === 1 ? "" : "s"}.`);
        if (!pin) return;
        const wait = progress("Placing your order...", "Talking to Formbar. Please don't close this page.", { item: cover(q.items[0]) });
        const promoCode = q.promo?.code || "";
        try {
            let bought;
            let failed = [];
            if (target.mode === "cart") {
                const r = await api("POST", "/cart/checkout", { listingIds: q.items.map((i) => i.id), expectedTotal: q.subtotal, pin, promoCode });
                bought = r.bought.map((b) => ({ ...b, item: b.item || q.items.find((i) => i.id === b.id)?.item }));
                failed = r.failed;
                setMe((m) => ({ ...m, cartCount: r.cart.count }));
            } else {
                await api("POST", `/listings/${target.listingId}/${target.mode}`, { pin, promoCode, expectedPrice: q.subtotal });
                bought = q.items.map((i) => ({ id: i.id, title: i.title, item: i.item, price: i.charge }));
            }
            await wait.finish();
            play("charaThanks");
            savedPromo = "";
            refreshMe().catch(() => {});
            setDoneInfo({ q, bought, failed });
        } catch (err) {
            wait.close();
            await errorDialog(err);
            load(savedPromo);
        }
    };

    return (
        <>
            <PageHead title="Checkout" />
            <main id="view">
                <div className="co-wii">
                    <div className="co-list-head">
                        <span>
                            {target.mode === "pay" ? "Paying for" : "You're buying"} {count} item{count === 1 ? "" : "s"}
                            {q.sellers.length > 1 ? ` from ${q.sellers.length} sellers` : ""}
                        </span>
                    </div>
                    <motion.div className="co-review" variants={stagger(0.08)} initial="hidden" animate="show">
                        {q.items.map((i) => (
                            <motion.div className="card co-item" key={i.id} variants={rowIn}>
                                <a href={`#/listing/${i.id}`}>
                                    <Art item={cover(i)} qty={i.quantity} />
                                </a>
                                <div>
                                    <a className="title" href={`#/listing/${i.id}`}>
                                        <ListingTitle l={i} />
                                    </a>
                                    <div className="muted">
                                        {i.seller.displayName} · {kind(i)}
                                        {i.quantity > 1 ? ` · Qty ${i.quantity}` : ""}
                                    </div>
                                </div>
                                <div className="co-price">
                                    <AnimatePresence>
                                        {i.discount > 0 && (
                                            <motion.s className="muted" initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }}>
                                                {fmt(i.price)}{" "}
                                            </motion.s>
                                        )}
                                    </AnimatePresence>
                                    <b>
                                        <RollingNumber value={i.charge} />
                                    </b>{" "}
                                    <small className="muted">Digipogs</small>
                                </div>
                            </motion.div>
                        ))}
                    </motion.div>
                    {q.trading?.length > 0 && (
                        <div className="co-trading">
                            <span className="muted">Plus the item{q.trading.length === 1 ? "" : "s"} you offered:</span>
                            {q.trading.map((t, n) => (
                                <div className="co-trade-item" key={n}>
                                    <Art item={{ name: t.name, image: t.image }} qty={t.quantity} />
                                    <div>
                                        <b>{t.name}</b>
                                        <div className="muted">Qty {fmt(t.quantity)}</div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                    <motion.div className={`co-points panel${short ? " short" : ""}`} initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: 0.25, type: "spring", stiffness: 260, damping: 22 }}>
                        <AnimatePresence initial={false}>
                            {q.discount > 0 && (
                                <motion.div className="co-points-row" key="price" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
                                    <span>Price</span>
                                    <b>{fmt(q.subtotal)}</b>
                                </motion.div>
                            )}
                        </AnimatePresence>
                        {q.promo ? (
                            <motion.div className="co-points-row co-promo-row" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: "spring", stiffness: 400, damping: 18 }}>
                                <span>
                                    Promo code <b className="co-code">{q.promo.code}</b>{" "}
                                    <button className="btn small" data-sfx="close" onClick={() => load("")}>
                                        Remove
                                    </button>
                                </span>
                                <motion.b className="co-saved" initial={{ scale: 1.8 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 300, damping: 10 }}>
                                    −{fmt(q.discount)}
                                </motion.b>
                            </motion.div>
                        ) : (
                            <>
                                <form
                                    className="co-promo"
                                    autoComplete="off"
                                    onSubmit={(e) => {
                                        e.preventDefault();
                                        if (!code.trim()) return;
                                        load(code.trim());
                                    }}
                                >
                                    <input className="field" maxLength={32} placeholder="Promo code" spellCheck={false} aria-label="Promo code" value={code} onChange={(e) => setCode(e.target.value)} />
                                    <button className="btn small" type="submit">
                                        Apply
                                    </button>
                                </form>
                                <AnimatePresence>
                                    {promoError && (
                                        <motion.p className="co-promo-error" initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: [0, -8, 8, -4, 0] }} exit={{ opacity: 0 }}>
                                            {promoError}
                                        </motion.p>
                                    )}
                                </AnimatePresence>
                            </>
                        )}
                        <div className="co-points-row co-needed">
                            <span>Digipogs needed</span>
                            <b>
                                <RollingNumber value={q.total} />
                            </b>
                        </div>
                        <div className="co-points-row co-after">
                            <span>Balance after purchase</span>
                            <b>{short ? "Not enough!" : <RollingNumber value={after} />}</b>
                        </div>
                    </motion.div>
                    <div className="co-foot">
                        <motion.a className="btn co-back" href={backTo} data-sfx="close" whileTap={{ scale: 0.95 }}>
                            Back
                        </motion.a>
                        <Points value={digipogs} />
                        <motion.button className="btn primary co-place" data-sfx="decide" disabled={short} onClick={placeOrder} whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.94 }} animate={short ? {} : { boxShadow: ["0 0 0 0 rgba(165,101,238,0.45)", "0 0 0 10px rgba(165,101,238,0)"] }} transition={{ boxShadow: { repeat: Infinity, duration: 1.6 }, scale: { type: "spring", stiffness: 400, damping: 17 } }}>
                            Buy
                        </motion.button>
                    </div>
                    <div className="co-small">
                        <p className="muted co-fine">
                            You'll confirm with your Formbar PIN, and the item{count === 1 ? " goes" : "s go"} to your Formbar inventory within a minute.
                            {q.tax ? ` The price includes ${fmt(q.tax)} Fbay sales tax (${q.taxPercent}%).` : ""}
                        </p>
                        <details className="co-where">
                            <summary>Where your digipogs go</summary>
                            <table className="co-split">
                                <tbody>
                                    {q.sellers.map((s) => (
                                        <tr key={s.id}>
                                            <td>
                                                {s.displayName} <span className="muted">(seller)</span>
                                            </td>
                                            <td>{fmt(s.gets)}</td>
                                        </tr>
                                    ))}
                                    {q.tax > 0 && (
                                        <tr>
                                            <td>Fbay sales tax</td>
                                            <td>{fmt(q.tax)}</td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                            <p className="muted co-fine">Formbar also keeps 10% of every transfer it delivers, so sellers see a little less than shown here.</p>
                        </details>
                    </div>
                </div>
            </main>
        </>
    );
}

/** After paying: a check mark draws itself and the items drop in, like "Download complete". */
function OrderDone({ q, bought, failed }) {
    const paid = bought.reduce((n, b) => n + b.price, 0);
    const saved = q.items.filter((i) => bought.some((b) => b.id === i.id)).reduce((n, i) => n + i.discount, 0);
    return (
        <>
            <PageHead title="Thank you!" />
            <main id="view">
                <motion.div className="panel co-done" initial={{ opacity: 0, scale: 0.85 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: "spring", stiffness: 260, damping: 20 }}>
                    <DoneMark />
                    <h2>{failed.length ? "Part of your order went through" : "Your order is complete!"}</h2>
                    <p>
                        You paid <b>{pogs(paid)}</b>
                        {saved ? (
                            <>
                                , and saved <b>{fmt(saved)}</b> with {q.promo.code}
                            </>
                        ) : null}
                        . {bought.length === 1 ? "Your item is" : "Your items are"} on the way to your Formbar inventory.
                    </p>
                    <motion.ul className="co-done-list" variants={stagger(0.12, 0.5)} initial="hidden" animate="show">
                        {bought.map((b) => (
                            <motion.li key={b.id} variants={{ hidden: { opacity: 0, y: -20 }, show: { opacity: 1, y: 0, transition: { type: "spring", stiffness: 400, damping: 18 } } }}>
                                <a href={`#/listing/${b.id}`}>
                                    <ListingTitle l={b} />
                                </a> <b>{fmt(b.price)}</b>
                            </motion.li>
                        ))}
                    </motion.ul>
                    {failed.length > 0 && (
                        <p style={{ color: "var(--bad)" }}>
                            <b>Couldn't buy {failed.map((f) => f.title).join(", ")}:</b> {failed[0].error} You weren't charged for {failed.length === 1 ? "it" : "them"}.
                        </p>
                    )}
                    <div className="co-done-actions">
                        <a className="btn" href="#/my/buying">
                            My purchases
                        </a>
                        <button className="btn primary" onClick={() => go("#/shop")}>
                            Keep shopping
                        </button>
                    </div>
                </motion.div>
            </main>
        </>
    );
}
