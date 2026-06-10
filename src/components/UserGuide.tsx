"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Interactive first-run onboarding guide.
 *
 * A simple, swipeable/clickable multi-step overlay that introduces the core
 * features of the app. It is shown automatically on a visitor's first visit
 * (tracked in localStorage) and can be reopened anytime from the "?" help
 * button in the header.
 */

interface Props {
  open: boolean;
  onClose: () => void;
}

interface Step {
  icon: React.ReactNode;
  title: string;
  body: string;
}

const STEPS: Step[] = [
  {
    icon: <TrainIcon />,
    title: "Welcome to MY Transit Live",
    body: "Track Malaysia's buses and trains in real time — see where they are right now and when they'll arrive. Here's a 30-second tour.",
  },
  {
    icon: <SearchIcon />,
    title: "Search a route or stop",
    body: "Start typing a route number, line, or stop name in the search box. Tap a route to draw it on the map, or a stop to see its arrivals.",
  },
  {
    icon: <PinIcon />,
    title: "Tap a stop for live arrivals",
    body: "Open any stop to view the next scheduled departures plus approximate live ETAs estimated from nearby vehicle positions.",
  },
  {
    icon: <BusIcon />,
    title: "Follow a vehicle",
    body: "Moving dots on the map are live vehicles. Tap one to draw its full route, then tap any stop along it for details.",
  },
  {
    icon: <LayersIcon />,
    title: "Switch the live feed",
    body: "Use the Live feed selector to choose an operator or line. Feeds marked “schedule only” have timetables but no live positions.",
  },
  {
    icon: <CameraIcon />,
    title: "Spot vehicles in AR",
    body: "On your phone, open AR View and point your camera around you to see nearby buses or trains overlaid on the real world.",
  },
];

export default function UserGuide({ open, onClose }: Props) {
  const [step, setStep] = useState(0);
  const last = STEPS.length - 1;

  const next = useCallback(
    () => setStep((s) => Math.min(s + 1, last)),
    [last],
  );
  const back = useCallback(() => setStep((s) => Math.max(s - 1, 0)), []);

  // Keyboard navigation: Esc closes, arrows move between steps.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") back();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, next, back]);

  if (!open) return null;

  const cur = STEPS[step];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="guide-title"
      data-testid="user-guide"
    >
      {/* Backdrop */}
      <button
        aria-label="Close guide"
        onClick={onClose}
        className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm"
      />

      {/* Card */}
      <div className="relative w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl">
        {/* Skip / close */}
        <button
          onClick={onClose}
          className="absolute right-3 top-3 z-10 rounded-full px-2 py-1 text-xs font-medium text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          data-testid="guide-skip"
        >
          {step === last ? "Close" : "Skip"}
        </button>

        {/* Illustration band */}
        <div className="flex h-32 items-center justify-center bg-gradient-to-br from-blue-600 to-blue-500 text-white">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-white/15 ring-4 ring-white/20">
            {cur.icon}
          </div>
        </div>

        {/* Content */}
        <div className="px-6 pb-6 pt-5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-blue-600">
            Step {step + 1} of {STEPS.length}
          </p>
          <h2
            id="guide-title"
            className="mt-1 text-lg font-bold text-slate-900"
          >
            {cur.title}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            {cur.body}
          </p>

          {/* Progress dots */}
          <div className="mt-5 flex items-center justify-center gap-1.5">
            {STEPS.map((_, i) => (
              <button
                key={i}
                aria-label={`Go to step ${i + 1}`}
                aria-current={i === step}
                onClick={() => setStep(i)}
                className={`h-1.5 rounded-full transition-all ${
                  i === step
                    ? "w-5 bg-blue-600"
                    : "w-1.5 bg-slate-300 hover:bg-slate-400"
                }`}
              />
            ))}
          </div>

          {/* Controls */}
          <div className="mt-5 flex items-center justify-between gap-3">
            <button
              onClick={back}
              disabled={step === 0}
              className="rounded-md px-3 py-2 text-sm font-medium text-slate-600 enabled:hover:bg-slate-100 disabled:opacity-0"
            >
              Back
            </button>
            {step === last ? (
              <button
                onClick={onClose}
                data-testid="guide-done"
                className="rounded-md bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700"
              >
                Get started
              </button>
            ) : (
              <button
                onClick={next}
                data-testid="guide-next"
                className="rounded-md bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700"
              >
                Next
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* --- Inline icons (stroke = currentColor, sized for the 16x16 band badge) --- */

function iconProps() {
  return {
    width: 28,
    height: 28,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
}

function TrainIcon() {
  return (
    <svg {...iconProps()}>
      <rect x="5" y="3" width="14" height="13" rx="3" />
      <path d="M5 10h14" />
      <path d="M9 16l-2 4M15 16l2 4" />
      <circle cx="9" cy="13" r="0.6" />
      <circle cx="15" cy="13" r="0.6" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg {...iconProps()}>
      <circle cx="11" cy="11" r="6" />
      <path d="M20 20l-3.5-3.5" />
    </svg>
  );
}

function PinIcon() {
  return (
    <svg {...iconProps()}>
      <path d="M12 21s7-5.5 7-11a7 7 0 1 0-14 0c0 5.5 7 11 7 11z" />
      <circle cx="12" cy="10" r="2.5" />
    </svg>
  );
}

function BusIcon() {
  return (
    <svg {...iconProps()}>
      <rect x="4" y="4" width="16" height="13" rx="2" />
      <path d="M4 11h16" />
      <path d="M7 17v3M17 17v3" />
      <circle cx="8" cy="14" r="0.6" />
      <circle cx="16" cy="14" r="0.6" />
    </svg>
  );
}

function LayersIcon() {
  return (
    <svg {...iconProps()}>
      <path d="M12 3l9 5-9 5-9-5 9-5z" />
      <path d="M3 13l9 5 9-5" />
    </svg>
  );
}

function CameraIcon() {
  return (
    <svg {...iconProps()}>
      <path d="M4 8a2 2 0 0 1 2-2h2l1.5-2h5L18 6h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8z" />
      <circle cx="12" cy="12" r="3.2" />
    </svg>
  );
}
