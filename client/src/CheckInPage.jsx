import BankPaymentStatus from "./BankPaymentStatus.jsx";
import { RememberTerminalCard } from "./SavedPaymentMethods.jsx";
import { useEffect, useMemo, useRef, useState } from "react";

const parkRules = [
  "This property is privately owned. Management reserves the right to refuse service to anyone and is not responsible for accidents, injuries, or loss of money or valuables of any kind.",
  "I agree to read and comply with all campground rules and regulations provided by the office and/or posted on the park map or brochure.",
  "Riverpark RV Resort is not liable for damage to any vehicle, RV, trailer, or personal property.",
  "Grass is watered nightly between 8:00 PM and 6:00 AM.",
];

const discountOptions = ["AAA", "Good Sam", "Veterans", "AARP"];

function formatDate(value) {
  if (!value) return "Not set";
  return new Date(`${value}T12:00:00`).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function getArrivalStay(reservation, date) {
  return getReservationVisits(reservation).find(
    (visit) => visit.arrival_date === date
  )?.firstStay;
}

function getReservationVisits(reservation) {
  const sortedStays = [...(reservation?.siteStays || [])].sort((left, right) =>
    String(left.arrival_date || "").localeCompare(
      String(right.arrival_date || "")
    )
  );
  const visits = [];

  for (const stay of sortedStays) {
    const currentVisit = visits.at(-1);

    if (currentVisit && currentVisit.leave_date === stay.arrival_date) {
      currentVisit.stays.push(stay);
      currentVisit.leave_date = stay.leave_date;
      continue;
    }

    visits.push({
      id: stay.id,
      firstStay: stay,
      stays: [stay],
      arrival_date: stay.arrival_date,
      leave_date: stay.leave_date,
    });
  }

  return visits;
}

function getCheckInForStay(reservation, stay) {
  if (!reservation || !stay) return null;

  const stayCheckIn = (reservation.checkIns || []).find(
    (checkIn) => Number(checkIn.reservationSiteStayId) === Number(stay.id)
  );

  if (stayCheckIn) return stayCheckIn;

  return Number(reservation.checkIn?.reservationSiteStayId) === Number(stay.id)
    ? reservation.checkIn
    : null;
}

function getDefaultRvType(reservation) {
  if (reservation.motorhome_class_a) return "Motor home — Class A";
  if (reservation.motorhome_class_c) return "Motor home — Class C";
  return reservation.rv_kind || "";
}

function formatCurrency(value) {
  const amount = Number(value);

  if (!Number.isFinite(amount)) return "Not set";

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(amount);
}

function getNightPaymentProgress(reservation) {
  const total = Number(
    reservation?.totalStayNights ??
      reservation?.totals?.numberOfNights ??
      reservation?.totalChargeableNights
  );
  const hasChargeableProgress =
    reservation?.paidChargeableNights !== null &&
    reservation?.paidChargeableNights !== undefined &&
    reservation?.totalChargeableNights !== null &&
    reservation?.totalChargeableNights !== undefined;
  const hasPaidStayProgress =
    reservation?.paidStayNights !== null &&
    reservation?.paidStayNights !== undefined;

  if (!hasPaidStayProgress && !hasChargeableProgress) return null;

  const paidChargeableNights = Number(reservation?.paidChargeableNights);
  const totalChargeableNights = Number(reservation?.totalChargeableNights);
  const paid = Number(
    reservation?.paidStayNights ??
      (hasChargeableProgress &&
      Number.isFinite(paidChargeableNights) &&
      Number.isFinite(totalChargeableNights) &&
      paidChargeableNights >= totalChargeableNights
        ? total
        : paidChargeableNights)
  );

  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(paid)) {
    return null;
  }

  const safePaid = Math.min(Math.max(paid, 0), total);
  return { total, paid: safePaid, unpaid: Math.max(total - safePaid, 0) };
}

function getCheckInCardBalance(reservation) {
  if (
    reservation?.cardRemainingBalance !== null &&
    reservation?.cardRemainingBalance !== undefined
  ) {
    return Math.max(Number(reservation.cardRemainingBalance) || 0, 0);
  }

  const standardBalance = Number(reservation?.remainingBalance || 0);

  if (standardBalance <= 0) return 0;

  const amountWithCardPricing = standardBalance * 1.03;
  return (
    Math.round((Math.ceil(amountWithCardPricing - 0.99) + 0.99) * 100) / 100
  );
}

function getCheckInBankBalance(reservation) {
  const storedBankBalance = Number(reservation?.bankRemainingBalance);

  if (storedBankBalance > 0) return storedBankBalance;

  const selectedBalance = Number(reservation?.remainingBalance);

  if (selectedBalance > 0) return selectedBalance;

  const cardBalance = getCheckInCardBalance(reservation);
  const bankTotal = Number(reservation?.bankTotalPrice);
  const cardTotal = Number(reservation?.cardTotalPrice);

  if (cardBalance > 0 && bankTotal > 0 && cardTotal > 0) {
    return Math.round(cardBalance * (bankTotal / cardTotal) * 100) / 100;
  }

  if (cardBalance > 0) {
    for (let candidate = Math.floor(cardBalance); candidate > 0; candidate -= 1) {
      const amountWithCardPricing = candidate * 1.03;
      const candidateCardPrice =
        Math.round(
          (Math.ceil(amountWithCardPricing - 0.99) + 0.99) * 100
        ) / 100;

      if (candidateCardPrice === cardBalance) return candidate;
      if (cardBalance - candidate > 10) break;
    }
  }

  return 0;
}

function createCheckInForm(reservation) {
  const selectedDiscounts = (reservation.requestedDiscounts || []).map(
    (discount) => (discount === "Vets" ? "Veterans" : discount)
  );

  return {
    guestCount: "1",
    homeState: "",
    postalCode: "",
    rvMake: "",
    rvYear: "",
    rvType: getDefaultRvType(reservation),
    discountMemberships: selectedDiscounts.filter((discount) =>
      discountOptions.includes(discount)
    ),
    guestNotes: "",
    signedName: `${reservation.first_name || ""} ${reservation.last_name || ""}`.trim(),
    signatureDataUrl: "",
    rulesAccepted: false,
  };
}

function SignaturePad({ value, onChange }) {
  const canvasRef = useRef(null);
  const drawingRef = useRef(false);
  const hasInkRef = useRef(Boolean(value));

  function getPoint(event) {
    const canvas = canvasRef.current;
    const bounds = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - bounds.left) / bounds.width) * canvas.width,
      y: ((event.clientY - bounds.top) / bounds.height) * canvas.height,
    };
  }

  function startDrawing(event) {
    const canvas = canvasRef.current;
    const context = canvas.getContext("2d");
    const point = getPoint(event);
    drawingRef.current = true;
    hasInkRef.current = true;
    canvas.setPointerCapture(event.pointerId);
    context.beginPath();
    context.moveTo(point.x, point.y);
    context.lineWidth = 5;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.strokeStyle = "#183b35";
  }

  function draw(event) {
    if (!drawingRef.current) return;
    const canvas = canvasRef.current;
    const context = canvas.getContext("2d");
    const point = getPoint(event);
    context.lineTo(point.x, point.y);
    context.stroke();
  }

  function finishDrawing() {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    if (hasInkRef.current) onChange(canvasRef.current.toDataURL("image/png"));
  }

  function clearSignature() {
    const canvas = canvasRef.current;
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    hasInkRef.current = false;
    onChange("");
  }

  return (
    <div className="signature-pad-shell">
      <canvas
        ref={canvasRef}
        className="signature-pad"
        width="1200"
        height="340"
        aria-label="Signature pad"
        onPointerDown={startDrawing}
        onPointerMove={draw}
        onPointerUp={finishDrawing}
        onPointerCancel={finishDrawing}
      />
      <span className="signature-line-label">Sign above this line</span>
      <button type="button" className="signature-clear" onClick={clearSignature}>
        Clear signature
      </button>
    </div>
  );
}

function CompletedCheckIn({ reservation, stay, checkIn, onBack }) {
  return (
    <section className="checkin-kiosk-card checkin-complete-card">
      <div className="checkin-success-mark">✓</div>
      <p className="checkin-eyebrow">Checked in</p>
      <h2>Welcome, {reservation.first_name}</h2>
      <p>
        Site {stay?.site_number || "—"}
        {" • "}
        {new Date(checkIn.checkedInAt).toLocaleString()}
      </p>
      <div className="checkin-complete-signature">
        <span>Signed by {checkIn.signedName}</span>
        <img src={checkIn.signatureDataUrl} alt={`${checkIn.signedName}'s signature`} />
      </div>
      <button type="button" className="primary-button checkin-large-button" onClick={onBack}>
        Back to today’s arrivals
      </button>
    </section>
  );
}

export default function CheckInPage({
  reservations,
  today,
  isLoading = false,
  onSubmit,
  onOpenReservation,
  onLoadReservation,
  terminalReader,
  terminalReaderError,
  terminalPayment,
  terminalError,
  onSendToTerminal,
  onRecordOfficePayment,
  onRetryTerminal,
  onCancelTerminal,
  onCancelAllTerminal,
  isCancelingAllTerminal = false,
  onRefreshTerminalReader,
  isRefreshingTerminalReader = false,
  onActiveReservationChange,
}) {
  const [activeReservationId, setActiveReservationId] = useState(null);
  const [activeStayId, setActiveStayId] = useState(null);
  const [form, setForm] = useState(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [rememberCard, setRememberCard] = useState(false);
  const [isRecordingPayment, setIsRecordingPayment] = useState(false);
  const [officePaymentAmount, setOfficePaymentAmount] = useState("");
  const [checkNumber, setCheckNumber] = useState("");
  const [isCheckNumberOpen, setIsCheckNumberOpen] = useState(false);
  const [isCashCheckOpen, setIsCashCheckOpen] = useState(false);
  const [search, setSearch] = useState("");

  const arrivals = useMemo(
    () =>
      reservations
        .filter((reservation) => reservation.status !== "canceled")
        .flatMap((reservation) =>
          getReservationVisits(reservation)
            .filter((visit) => visit.arrival_date === today)
            .map((visit) => ({
              reservation,
              visit,
              stay: visit.firstStay,
              checkIn: getCheckInForStay(reservation, visit.firstStay),
            }))
        )
        .filter((arrival) => {
          const query = search.trim().toLowerCase();
          if (!query) return true;
          return [
            arrival.reservation.first_name,
            arrival.reservation.last_name,
            arrival.reservation.phone_number,
            arrival.stay?.site_number,
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase()
            .includes(query);
        })
        .sort((a, b) => {
          const checkInOrder =
            Number(Boolean(a.checkIn)) - Number(Boolean(b.checkIn));

          if (checkInOrder !== 0) {
            return checkInOrder;
          }

          return (
            Number(a.stay?.site_number || 0) -
            Number(b.stay?.site_number || 0)
          );
        }),
    [reservations, search, today]
  );
  const activeReservation = reservations.find(
    (reservation) => reservation.id === activeReservationId
  );
  const activeStay = activeReservation?.siteStays?.find(
    (stay) => Number(stay.id) === Number(activeStayId)
  );
  const activeCheckIn = getCheckInForStay(activeReservation, activeStay);

  useEffect(() => {
    onActiveReservationChange?.(activeReservationId);

    return () => onActiveReservationChange?.(null);
  }, [activeReservationId, onActiveReservationChange]);

  async function beginCheckIn(reservation, stay) {
    setErrorMessage("");

    try {
      const completeReservation =
        getCheckInForStay(reservation, stay) &&
        !getCheckInForStay(reservation, stay)?.signatureDataUrl
          ? await onLoadReservation(reservation.id)
          : reservation;
      setRememberCard(false);
      setActiveReservationId(completeReservation.id);
      setActiveStayId(stay.id);
      setForm(createCheckInForm(completeReservation));
      setIsCashCheckOpen(false);
      setIsCheckNumberOpen(false);
      setCheckNumber("");
      const bankBalance = getCheckInBankBalance(completeReservation);
      setOfficePaymentAmount(bankBalance > 0 ? bankBalance.toFixed(2) : "");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (error) {
      setErrorMessage(error.message);
    }
  }

  async function recordCashCheckPayment(tenderType) {
    const amount = Number(officePaymentAmount);

    if (!Number.isFinite(amount) || amount <= 0) {
      setErrorMessage("Enter a cash or check amount greater than zero.");
      return;
    }

    if (tenderType === "check" && !checkNumber.trim()) {
      setErrorMessage("Enter the check number.");
      return;
    }

    setErrorMessage("");
    setIsRecordingPayment(true);

    try {
      const updatedReservation = await onRecordOfficePayment(
        activeReservation,
        amount,
        tenderType,
        checkNumber
      );
      const remainingBankBalance = getCheckInBankBalance(updatedReservation);
      setOfficePaymentAmount(
        remainingBankBalance > 0 ? remainingBankBalance.toFixed(2) : ""
      );
      if (tenderType === "check") {
        setCheckNumber("");
        setIsCheckNumberOpen(false);
      }
    } catch (error) {
      setErrorMessage(error.message);
    } finally {
      setIsRecordingPayment(false);
    }
  }

  function updateField(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function submitCheckIn(event) {
    event.preventDefault();
    setErrorMessage("");

    if (!form.signatureDataUrl) {
      setErrorMessage("Please sign in the signature box before finishing.");
      return;
    }

    try {
      setIsSubmitting(true);
      const standardBalance = getCheckInBankBalance(activeReservation);
      const cardBalance = getCheckInCardBalance(activeReservation);
      const selectedBalance = cardBalance;
      const nightProgress = getNightPaymentProgress(activeReservation);
      const paymentIsDue = nightProgress
        ? nightProgress.unpaid > 0 || selectedBalance > 0
        : selectedBalance > 0;

      if (paymentIsDue && selectedBalance <= 0) {
        throw new Error(
          "The nightly payment amount is not available. Open the reservation and check its nightly rate."
        );
      }

      if (paymentIsDue) {
        const checkInForm = { ...form, siteStayId: activeStay.id };
        const result = await onSendToTerminal(
          activeReservation,
          checkInForm,
          selectedBalance,
          "card",
          rememberCard
        );

        if (!result) {
          setErrorMessage(
            "The payment could not be sent to the Terminal. Check the reader message below."
          );
        }
      } else {
        await onSubmit(activeReservation, {
          ...form,
          siteStayId: activeStay.id,
        });
      }
    } catch (error) {
      setErrorMessage(error.message);
    } finally {
      setIsSubmitting(false);
    }
  }

  if (activeReservation && activeStay && activeCheckIn) {
    return (
      <CompletedCheckIn
        reservation={activeReservation}
        stay={activeStay}
        checkIn={activeCheckIn}
        onBack={() => {
          setActiveReservationId(null);
          setActiveStayId(null);
          setForm(null);
        }}
      />
    );
  }

  if (activeReservation && form) {
    const arrivalStay = activeStay || getArrivalStay(activeReservation, today);
    const reservationVisits = getReservationVisits(activeReservation);
    const activeVisit = reservationVisits.find(
      (visit) => Number(visit.firstStay.id) === Number(arrivalStay.id)
    );
    const remainingVisits = reservationVisits.filter(
      (visit) => visit.arrival_date >= arrivalStay.arrival_date
    );
    const standardBalance = getCheckInBankBalance(activeReservation);
    const cardBalance = getCheckInCardBalance(activeReservation);
    const nightProgress = getNightPaymentProgress(activeReservation);
    const totalPayableNights = Number(
      activeReservation.totalChargeableNights ?? nightProgress?.total
    );
    const paidPayableNights = Number(
      activeReservation.paidChargeableNights ?? nightProgress?.paid
    );
    const safePaidPayableNights = Math.min(
      Math.max(paidPayableNights, 0),
      totalPayableNights
    );
    const paymentNightProgress =
      Number.isFinite(totalPayableNights) &&
      totalPayableNights > 0 &&
      Number.isFinite(paidPayableNights)
        ? {
            total: totalPayableNights,
            paid: safePaidPayableNights,
            unpaid: Math.max(
              totalPayableNights - safePaidPayableNights,
              0
            ),
          }
        : null;
    const freeNightCount = nightProgress && paymentNightProgress
      ? Math.max(
          nightProgress.total - paymentNightProgress.total,
          0
        )
      : 0;
    const hasBalance = paymentNightProgress
      ? paymentNightProgress.unpaid > 0 || standardBalance > 0 || cardBalance > 0
      : standardBalance > 0 || cardBalance > 0;
    const activeTerminalPayment =
      terminalPayment?.reservationId === activeReservation.id
        ? terminalPayment
        : null;
    const terminalInProgress = activeTerminalPayment?.status === "in_progress";
    const terminalFinalizing = activeTerminalPayment?.status === "finalizing";
    const terminalFailed = activeTerminalPayment?.status === "failed";
    const terminalBusy = ["in_progress", "failed", "finalizing"].includes(
      terminalPayment?.status
    );
    const readerOnline = terminalReader?.status === "online";

    return (
      <form className="checkin-kiosk-card" onSubmit={submitCheckIn}>
        <header className="checkin-kiosk-header">
          <button
            type="button"
            className="checkin-back-button"
            onClick={() => {
              setActiveReservationId(null);
              setActiveStayId(null);
              setForm(null);
            }}>
            ← Office view
          </button>
          <div className="checkin-brand-mark">R</div>
          <p className="checkin-eyebrow">Riverpark RV Resort</p>
          <h2>Welcome to the river</h2>
          <p>Please confirm your stay details and sign our park agreement.</p>
        </header>

        <section className="checkin-stay-banner">
          <div><span>Guest</span><strong>{activeReservation.first_name} {activeReservation.last_name}</strong></div>
          <div><span>{activeVisit?.stays.length > 1 ? "Sites" : "Site"}</span><strong>{activeVisit?.stays.map((stay) => stay.site_number).join(" → ") || arrivalStay?.site_number || "—"}</strong></div>
          <div><span>Arrival</span><strong>{formatDate(arrivalStay?.arrival_date)}</strong></div>
          <div><span>Departure</span><strong>{formatDate(activeVisit?.leave_date || arrivalStay?.leave_date)}</strong></div>
        </section>

        {remainingVisits.length > 1 ? (
          <section className="checkin-return-stays">
            <div>
              <p className="checkin-eyebrow">This reservation has return visits</p>
              <h3>Your remaining stays</h3>
              <p>
                Payment below covers the reservation nights shown here. The guest
                will appear in Check In again on each return date.
              </p>
            </div>
            <div className="checkin-return-stay-list">
              {remainingVisits.map((visit, index) => (
                <article key={visit.id}>
                  <span>{index === 0 ? "Current arrival" : `Return visit ${index}`}</span>
                  <strong>
                    {visit.stays.length === 1 ? "Site " : "Sites "}
                    {visit.stays.map((stay) => stay.site_number).join(" → ")}
                  </strong>
                  <small>
                    {formatDate(visit.arrival_date)} to {formatDate(visit.leave_date)}
                  </small>
                </article>
              ))}
            </div>
          </section>
        ) : null}

        <section className="checkin-form-section checkin-rules-section">
          <div className="checkin-section-heading"><span>01</span><div><h3>Park agreement</h3><p>Please read each item before signing.</p></div></div>
          <div className="checkin-rules-list">{parkRules.map((rule, index) => <div key={rule}><span>{index + 1}</span><p>{rule}</p></div>)}</div>
          <div className="checkin-important-notice"><strong>Please remember</strong><span>No parking in empty spaces or on grass. No refunds.</span></div>
          <label className="checkin-acceptance"><input type="checkbox" required checked={form.rulesAccepted} onChange={(event) => updateField("rulesAccepted", event.target.checked)} /><span><strong>I have read and agree to the park rules.</strong><small>My signature below confirms this agreement.</small></span></label>
        </section>

        <section className="checkin-form-section">
          <div className="checkin-section-heading"><span>02</span><div><h3>Signature</h3><p>Use your finger or Apple Pencil inside the box.</p></div></div>
          <label>Printed name<input required value={form.signedName} onChange={(event) => updateField("signedName", event.target.value)} /></label>
          <SignaturePad value={form.signatureDataUrl} onChange={(value) => updateField("signatureDataUrl", value)} />
        </section>

        <BankPaymentStatus reservation={activeReservation} />
        {hasBalance ? (
          <section className="checkin-terminal-section">
            <div>
              <span className={`terminal-reader-dot ${readerOnline ? "online" : "offline"}`} />
              <div>
                <strong>{terminalReader?.label || "Stripe Terminal"}</strong>
                <span>
                  {terminalReaderError
                    ? "Reader status unavailable"
                    : terminalReader
                    ? readerOnline
                      ? terminalReader.simulatorMode
                        ? "Test simulator — no real charge"
                        : "Online and ready"
                      : "Reader offline"
                    : "Checking reader connection…"}
                </span>
                {!readerOnline ? (
                  <button
                    type="button"
                    className="ghost-button checkin-reader-refresh"
                    disabled={isRefreshingTerminalReader}
                    onClick={onRefreshTerminalReader}>
                    {isRefreshingTerminalReader
                      ? "Checking reader…"
                      : "Check reader again"}
                  </button>
                ) : null}
              </div>
            </div>
            <div className="checkin-terminal-balance">
              <div className="checkin-stay-length-metric">
                <span>Reservation nights</span>
                <strong>
                  {nightProgress
                    ? `${nightProgress.total} ${
                        nightProgress.total === 1 ? "night" : "nights"
                      }`
                    : "Not set"}
                </strong>
              </div>
              <div>
                <span>Nights paid</span>
                <strong>
                  {paymentNightProgress
                    ? `${paymentNightProgress.paid} / ${paymentNightProgress.total}`
                    : "Not set"}
                </strong>
              </div>
              {paymentNightProgress?.unpaid > 0 ? (
                <div>
                  <span>Nights left to pay</span>
                  <strong>{paymentNightProgress.unpaid}</strong>
                </div>
              ) : null}
              {freeNightCount > 0 ? (
                <div>
                  <span>{freeNightCount === 1 ? "Free night" : "Free nights"}</span>
                  <strong>{freeNightCount} included</strong>
                </div>
              ) : null}
              {activeReservation.bankDailyPrice !== null &&
              activeReservation.bankDailyPrice !== undefined ? (
                <div>
                  <span>Cash/check per night</span>
                  <strong>
                    {formatCurrency(activeReservation.bankDailyPrice)}
                  </strong>
                </div>
              ) : null}
              {activeReservation.cardDailyPrice !== null &&
              activeReservation.cardDailyPrice !== undefined ? (
                <div>
                  <span>Card per night</span>
                  <strong>
                    {formatCurrency(activeReservation.cardDailyPrice)}
                  </strong>
                </div>
              ) : null}
            </div>
            {activeTerminalPayment ? (
              <div className={`checkin-terminal-progress ${activeTerminalPayment.status}`}>
                <strong>
                  {activeTerminalPayment.status === "succeeded"
                    ? "Payment approved"
                    : terminalFinalizing
                      ? "Payment approved — saving check-in"
                    : terminalFailed
                      ? "Payment needs attention"
                      : activeTerminalPayment.status === "canceled"
                        ? "Payment canceled"
                        : `Collecting ${formatCurrency(activeTerminalPayment.amount)}`}
                </strong>
                <span>{activeTerminalPayment.message}</span>
                {terminalFailed ? (
                  <>
                    <button
                      type="button"
                      className="primary-button"
                      onClick={onRetryTerminal}>
                      Try another card
                    </button>
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={onCancelTerminal}>
                      Cancel payment
                    </button>
                    <button
                      type="button"
                      className="ghost-button"
                      disabled={isCancelingAllTerminal}
                      onClick={onCancelAllTerminal}>
                      {isCancelingAllTerminal ? "Canceling all..." : "Cancel all"}
                    </button>
                  </>
                ) : null}
                {terminalInProgress ? (
                  <>
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={onCancelTerminal}>
                      Cancel reader
                    </button>
                    <button
                      type="button"
                      className="ghost-button"
                      disabled={isCancelingAllTerminal}
                      onClick={onCancelAllTerminal}>
                      {isCancelingAllTerminal ? "Canceling all..." : "Cancel all"}
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
            {terminalReaderError ? <div className="message error" role="alert">{terminalReaderError}</div> : null}
            {terminalError ? <div className="message error">{terminalError}</div> : null}
          </section>
        ) : null}

        {errorMessage ? <div className="message error checkin-message">{errorMessage}</div> : null}
        <footer className="checkin-submit-bar">
          <div>
            <strong>Ready to enjoy your stay?</strong>
            <span>
              {hasBalance
                ? "The guest will be checked in after the Terminal payment is approved."
                : null}
            </span>
          </div>
          {hasBalance ? (
            <div className="checkin-footer-payment-area">
              {isCashCheckOpen ? (
                <div className="checkin-cash-payment">
                  <label>
                    Cash or check amount
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={officePaymentAmount}
                      disabled={isRecordingPayment || terminalBusy}
                      onChange={(event) =>
                        setOfficePaymentAmount(event.target.value)
                      }
                    />
                  </label>
                  {isCheckNumberOpen ? (
                    <label>
                      Check number
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength="50"
                        value={checkNumber}
                        disabled={isRecordingPayment || terminalBusy}
                        onChange={(event) => setCheckNumber(event.target.value)}
                        placeholder="Required for check payments"
                        autoFocus
                      />
                    </label>
                  ) : null}
                  <div className="button-row">
                    <button
                      type="button"
                      className="ghost-button"
                      disabled={isRecordingPayment || terminalBusy}
                      onClick={() => {
                        setIsCheckNumberOpen(false);
                        setCheckNumber("");
                        recordCashCheckPayment("cash");
                      }}>
                      {isRecordingPayment ? "Recording…" : "Record cash"}
                    </button>
                    <button
                      type="button"
                      className="ghost-button"
                      disabled={
                        isRecordingPayment ||
                        terminalBusy ||
                        (isCheckNumberOpen && !checkNumber.trim())
                      }
                      onClick={() => {
                        if (!isCheckNumberOpen) {
                          setIsCheckNumberOpen(true);
                          return;
                        }

                        recordCashCheckPayment("check");
                      }}>
                      {isRecordingPayment ? "Recording…" : "Record check"}
                    </button>
                  </div>
                  <small>
                    Record this first for a split payment. The Terminal prices
                    will update to the remaining amount.
                  </small>
                </div>
              ) : null}
              <RememberTerminalCard checked={rememberCard} onChange={setRememberCard} disabled={isSubmitting || terminalBusy} />
              <div className="checkin-terminal-submit-actions">
                <button
                  type="button"
                  className="ghost-button checkin-large-button"
                  aria-expanded={isCashCheckOpen}
                  onClick={() => setIsCashCheckOpen((current) => !current)}>
                  {isCashCheckOpen
                    ? "Hide cash / check"
                    : `Cash / check ${formatCurrency(standardBalance)}`}
                </button>
                <button
                  type="submit"
                  name="terminal-price-type"
                  value="card"
                  className="primary-button checkin-large-button"
                  disabled={
                    isSubmitting ||
                    terminalBusy ||
                    terminalFailed ||
                    !readerOnline ||
                    cardBalance <= 0
                  }>
                  {isSubmitting
                    ? "Sending…"
                    : terminalInProgress
                      ? "Waiting for payment…"
                      : terminalFinalizing
                        ? "Saving check-in…"
                      : terminalBusy
                        ? "Terminal is busy"
                        : `Pay by card ${formatCurrency(cardBalance)}`}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="submit"
              className="primary-button checkin-large-button"
              disabled={isSubmitting}>
              {isSubmitting ? "Saving check-in…" : "Complete check-in"}
            </button>
          )}
        </footer>
      </form>
    );
  }

  const checkedInCount = arrivals.filter((arrival) => arrival.checkIn).length;

  return (
    <section className="card checkin-dashboard">
      <div className="checkin-dashboard-hero">
        <div><p className="checkin-eyebrow">Front desk</p><h2>Today’s arrivals</h2><p>{formatDate(today)} · Welcome each guest, collect their signature, and mark their arrival.</p></div>
        <div className="checkin-progress-ring">
          <strong>
            {isLoading ? "—" : `${checkedInCount}/${arrivals.length}`}
          </strong>
          <span>{isLoading ? "loading" : "checked in"}</span>
        </div>
      </div>
      <div className="checkin-dashboard-tools">
        <label>
          Find an arrival
          <input
            type="search"
            value={search}
            disabled={isLoading}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Guest, phone, or site number"
          />
        </label>
      </div>
      <div className="checkin-arrival-grid">
        {errorMessage ? <div className="message error">{errorMessage}</div> : null}
        {isLoading ? (
          <div className="checkin-empty-state" role="status" aria-live="polite">
            <div className="loading-spinner" aria-hidden="true" />
            <h3>Loading today’s arrivals…</h3>
            <p>Checking the reservation list now.</p>
          </div>
        ) : arrivals.length ? (
          arrivals.map(({ reservation, visit, stay, checkIn }) => {
            return <article key={`${reservation.id}-${stay.id}`} className={`checkin-arrival-card ${checkIn ? "complete" : ""}`}><div className="checkin-site-chip">Site {stay?.site_number || "—"}</div><div><h3>{reservation.first_name} {reservation.last_name}</h3><p>{reservation.phone_number || "No phone on file"}</p><p>{reservation.rv_kind || "RV type not set"} · Departing {formatDate(visit.leave_date)}</p></div><div className="checkin-arrival-actions"><span className={`checkin-status ${checkIn ? "complete" : "pending"}`}>{checkIn ? "✓ Checked in" : "Awaiting arrival"}</span><button type="button" className={checkIn ? "ghost-button" : "primary-button"} onClick={() => beginCheckIn(reservation, stay)}>{checkIn ? "View signed form" : "Start check-in"}</button><button type="button" className="checkin-text-button" onClick={() => onOpenReservation(reservation)}>Open reservation</button></div></article>;
          })
        ) : (
          <div className="checkin-empty-state">
            <span>☀</span>
            <h3>No arrivals found</h3>
            <p>There are no matching reservations arriving today.</p>
          </div>
        )}
      </div>
    </section>
  );
}
