"use client";

import { useEffect, useRef } from "react";
import "./retail-os-auth.css";

export function RetailOSAuthShell({ children }: { children: React.ReactNode }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const depthRef = useRef<HTMLDivElement>(null);
  const deviceRef = useRef<HTMLDivElement>(null);
  const chipRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const panel = panelRef.current;
    const depth = depthRef.current;
    const device = deviceRef.current;
    const chip = chipRef.current;
    if (!panel || !depth || !device || !chip) return;

    const onMove = (e: MouseEvent) => {
      const r = panel.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width - 0.5;
      const y = (e.clientY - r.top) / r.height - 0.5;
      depth.querySelectorAll(".blob").forEach((b, i) => {
        (b as HTMLElement).style.transform = `translate(${x * (14 + (i as number) * 5)}px, ${y * (14 + (i as number) * 5)}px)`;
      });
      device.style.transform = `rotateX(${8 - y * 10}deg) rotateY(${-14 + x * 12}deg) translateZ(40px)`;
      chip.style.transform = `translateZ(70px) rotateY(${-8 + x * 10}deg) translateY(${y * 8}px)`;
    };
    const onLeave = () => {
      device.style.transform = "rotateX(8deg) rotateY(-14deg) translateZ(40px)";
      chip.style.transform = "translateZ(70px) rotateY(-8deg)";
    };
    panel.addEventListener("mousemove", onMove);
    panel.addEventListener("mouseleave", onLeave);
    return () => {
      panel.removeEventListener("mousemove", onMove);
      panel.removeEventListener("mouseleave", onLeave);
    };
  }, []);

  useEffect(() => {
    const card = cardRef.current;
    const right = rightRef.current;
    if (!card || !right) return;
    const onMove = (e: MouseEvent) => {
      const r = card.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width - 0.5;
      const y = (e.clientY - r.top) / r.height - 0.5;
      card.style.transform = `rotateX(${y * -3}deg) rotateY(${x * 3}deg)`;
    };
    const onLeave = () => {
      card.style.transform = "rotateX(0) rotateY(0)";
    };
    right.addEventListener("mousemove", onMove);
    right.addEventListener("mouseleave", onLeave);
    return () => {
      right.removeEventListener("mousemove", onMove);
      right.removeEventListener("mouseleave", onLeave);
    };
  }, []);

  return (
    <div className="retail-os-auth">
      <div className="screen">
        {/* LEFT PANEL */}
        <div className="panel" ref={panelRef}>
          <div className="depth" ref={depthRef}>
            <div className="blob b1"></div>
            <div className="blob b2"></div>
            <div className="blob b3"></div>
            <div className="blob b4"></div>
          </div>

          <div className="brand" style={{ flexDirection: "column", alignItems: "flex-start", gap: 0 }}>
            <div className="logo-wrap">
              <div style={{ width: 56, height: 56, borderRadius: 14, background: "linear-gradient(155deg, #ffffff 0%, #dbeeff 100%)", display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "0 12px 22px -6px rgba(15,45,95,.45), inset 0 1px 0 rgba(255,255,255,.9), inset 0 -5px 8px rgba(120,160,220,.35)", transform: "rotateX(10deg) rotateY(-10deg)", transformStyle: "preserve-3d" }}>
                <svg viewBox="0 0 460 490" xmlns="http://www.w3.org/2000/svg" style={{ width: 32, height: 32 }}>
                  <defs>
                    <linearGradient id="ribbonGrad2" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#2aa9d4" />
                      <stop offset="55%" stopColor="#4fa4f5" />
                      <stop offset="100%" stopColor="#56c7a9" />
                    </linearGradient>
                    <linearGradient id="arrowGrad2" x1="0%" y1="100%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor="#3dbf8f" />
                      <stop offset="100%" stopColor="#5ccba9" />
                    </linearGradient>
                  </defs>
                  <path d="M 55.0,78.0 L 43.0,101.0 L 41.0,140.0 L 47.0,153.0 L 56.0,160.0 L 274.0,162.0 L 291.0,172.0 L 301.0,187.0 L 303.0,209.0 L 292.0,235.0 L 271.0,260.0 L 270.0,377.0 L 273.0,388.0 L 309.0,428.0 L 334.0,440.0 L 417.0,441.0 L 428.0,434.0 L 433.0,421.0 L 429.0,405.0 L 342.0,307.0 L 342.0,302.0 L 372.0,276.0 L 386.0,257.0 L 396.0,235.0 L 402.0,209.0 L 402.0,174.0 L 396.0,147.0 L 378.0,112.0 L 354.0,85.0 L 312.0,61.0 L 285.0,54.0 L 257.0,53.0 L 97.0,54.0 L 75.0,61.0 Z" fill="url(#ribbonGrad2)" />
                  <path d="M 240.0,212.0 L 231.0,207.0 L 220.0,206.0 L 139.0,207.0 L 133.0,209.0 L 109.0,230.0 L 53.0,288.0 L 45.0,303.0 L 41.0,320.0 L 41.0,410.0 L 45.0,419.0 L 49.0,423.0 L 55.0,426.0 L 66.0,426.0 L 74.0,422.0 L 173.0,323.0 L 185.0,309.0 L 189.0,309.0 L 192.0,313.0 L 193.0,339.0 L 200.0,349.0 L 206.0,354.0 L 215.0,357.0 L 225.0,357.0 L 235.0,354.0 L 240.0,350.0 L 244.0,342.0 L 245.0,321.0 L 244.0,221.0 Z" fill="url(#arrowGrad2)" />
                </svg>
              </div>
              <div className="logo-text">
                <span className="word-retail">Retail</span><span className="word-os">OS</span>
              </div>
            </div>
            <div className="tagline" style={{ marginTop: 10, fontSize: 11, letterSpacing: 3.5, color: "rgba(255,255,255,0.92)", fontWeight: 600 }}>AUTOMATE&nbsp; · &nbsp;MANAGE&nbsp; · &nbsp;GROW</div>
          </div>

          <div className="hero">
            <h1>Automate your<br />WhatsApp enquiries<br />in minutes</h1>
            <p>Retail OS helps businesses automate operations, manage inventory, and build stronger customer relationships — all in one place.</p>
            <div className="feature">
              <span className="tick"><svg viewBox="0 0 24 24" fill="none" stroke="#1f5c3a" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="4 12 9 17 20 6" /></svg></span>
              Centralized WhatsApp inbox for your entire team.
            </div>
            <div className="feature">
              <span className="tick"><svg viewBox="0 0 24 24" fill="none" stroke="#1f5c3a" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="4 12 9 17 20 6" /></svg></span>
              Automated routing and instant replies.
            </div>
            <div className="feature">
              <span className="tick"><svg viewBox="0 0 24 24" fill="none" stroke="#1f5c3a" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="4 12 9 17 20 6" /></svg></span>
              Seamless integration with your existing CRM.
            </div>
          </div>

          <div className="device" ref={deviceRef}>
            <div className="dhead">
              <div className="dot">RK</div>
              <div>
                <div className="dname">Riya Kapoor</div>
                <div className="dstatus">● Online on WhatsApp</div>
              </div>
            </div>
            <div className="bubble in">Hi, I&apos;d like pricing for the bulk order.</div>
            <div className="bubble out">Sure! Sending our catalog now 📦</div>
          </div>
          <div className="chip" ref={chipRef}>
            <div className="ic"><svg viewBox="0 0 24 24" fill="none" stroke="#8a5b00" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2v20M2 12h20" /></svg></div>
            <div><div className="t1">New lead qualified</div><div className="t2">Auto-routed to Sales</div></div>
          </div>
        </div>

        {/* RIGHT PANEL */}
        <div className="right" ref={rightRef}>
          <div className="right-scroll">
            <div className="card" ref={cardRef}>
              {children}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
