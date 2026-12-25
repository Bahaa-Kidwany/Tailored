import React, { useEffect, useMemo, useRef } from 'react';
import gsap from 'gsap';

export type AtelierBlueprintKey = 'jobs' | 'fit' | 'cv' | 'letter';

export interface AtelierLivingBackdropProps {
  activeBlueprint: AtelierBlueprintKey | null;
  stageRef: React.RefObject<HTMLDivElement | null>;
}

interface BastingMark {
  x: number;
  y: number;
  angle: number;
}

/**
 * Living Atelier Drafting Table Backdrop
 * 1. Layer 0: Parallax Atelier SVG Pattern (French curves, pocket seam, bodice block)
 * 2. Layer 1: Canvas 2D magnetic × basting marks (no continuous running stitch)
 * 3. Layer 2: GSAP feature-hover blueprint choreography (jobs, fit, cv shears, letter)
 * 4. Layer 3: Cursor-tracking warm kraft drafting lamp spotlight
 */
export const AtelierLivingBackdrop: React.FC<AtelierLivingBackdropProps> = ({
  activeBlueprint,
  stageRef,
}) => {
  const bgPatternRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const blueprintSvgRef = useRef<SVGSVGElement>(null);
  const mouseRef = useRef({
    x: typeof window !== 'undefined' ? window.innerWidth * 0.5 : 720,
    y: typeof window !== 'undefined' ? window.innerHeight * 0.45 : 400,
  });

  // Precompute 41 radial ticks for the 9-Pillar Fit half-moon blueprint
  const fitTicks = useMemo(() => {
    const cx = 720;
    const cy = 650;
    const r = 340;
    return Array.from({ length: 41 }, (_, i) => {
      const a = Math.PI * (1 - i / 40);
      const r1 = r - (i % 5 === 0 ? 22 : 12);
      return {
        index: i,
        x1: cx + r * Math.cos(a),
        y1: cy - r * Math.sin(a),
        x2: cx + r1 * Math.cos(a),
        y2: cy - r1 * Math.sin(a),
        active: i <= 34,
        major: i % 5 === 0,
      };
    });
  }, []);

  // Layer 0 + Layer 3: Smooth GSAP parallax & cursor drafting lamp
  useEffect(() => {
    const stage = stageRef.current;
    const bgPattern = bgPatternRef.current;
    if (!stage || !bgPattern) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const quickX = reducedMotion
      ? null
      : gsap.quickTo(bgPattern, 'x', { duration: 0.7, ease: 'power3.out' });
    const quickY = reducedMotion
      ? null
      : gsap.quickTo(bgPattern, 'y', { duration: 0.7, ease: 'power3.out' });

    const onMouseMove = (e: MouseEvent) => {
      mouseRef.current.x = e.clientX;
      mouseRef.current.y = e.clientY;
      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;
      stage.style.setProperty('--mx', `${(e.clientX / vw) * 100}%`);
      stage.style.setProperty('--my', `${(e.clientY / vh) * 100}%`);
      if (quickX && quickY) {
        quickX((e.clientX / vw - 0.5) * -28);
        quickY((e.clientY / vh - 0.5) * -28);
      }
    };

    window.addEventListener('mousemove', onMouseMove, { passive: true });
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
    };
  }, [stageRef]);

  // Layer 1: Canvas 2D magnetic × basting marks
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let width = 0;
    let height = 0;
    let marks: BastingMark[] = [];
    let rafId = 0;

    const buildGrid = () => {
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
      marks = [];
      const cols = Math.ceil(width / 180);
      const rows = Math.ceil(height / 180);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          marks.push({
            x: c * 180 + 90 + (r % 2) * 45,
            y: r * 180 + 90,
            angle: 0,
          });
        }
      }
    };

    const drawMarks = () => {
      ctx.clearRect(0, 0, width, height);
      const { x: mx, y: my } = mouseRef.current;
      for (const m of marks) {
        const dx = mx - m.x;
        const dy = my - m.y;
        const dist = Math.hypot(dx, dy);
        const prox = reducedMotion ? 0 : Math.max(0, 1 - dist / 240);
        const targetAngle = prox * Math.atan2(dy, dx);
        m.angle += (targetAngle - m.angle) * 0.1;

        ctx.save();
        ctx.translate(m.x, m.y);
        ctx.rotate(m.angle);
        ctx.strokeStyle =
          prox > 0.25
            ? `rgba(205, 174, 136, ${(0.14 + prox * 0.35).toFixed(3)})`
            : 'rgba(229, 224, 218, 0.1)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(-4, -4);
        ctx.lineTo(4, 4);
        ctx.moveTo(4, -4);
        ctx.lineTo(-4, 4);
        ctx.stroke();
        ctx.restore();
      }
    };

    buildGrid();
    window.addEventListener('resize', buildGrid);

    if (reducedMotion) {
      drawMarks();
    } else {
      const tick = () => {
        drawMarks();
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      window.removeEventListener('resize', buildGrid);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  // Layer 2: GSAP Feature-Hover Blueprint Choreography
  useEffect(() => {
    const svg = blueprintSvgRef.current;
    if (!svg) return;

    const ctx = gsap.context(() => {
      const keys: AtelierBlueprintKey[] = ['jobs', 'fit', 'cv', 'letter'];
      keys.forEach((k) => {
        if (k !== activeBlueprint) {
          gsap.to(`#bp-${k}`, { opacity: 0, duration: 0.25, overwrite: true });
        }
      });

      if (!activeBlueprint) return;

      const group = svg.querySelector(`#bp-${activeBlueprint}`);
      if (!group) return;

      const paths = group.querySelectorAll<SVGGeometryElement>('.bp-draw');
      paths.forEach((p) => {
        const len = p.getTotalLength ? p.getTotalLength() : 1200;
        gsap.set(p, { strokeDasharray: len, strokeDashoffset: len });
      });

      if (activeBlueprint === 'fit') {
        gsap.set('.bp-fit-tick', { opacity: 0 });
      }

      const tl = gsap.timeline();
      tl.to(group, { opacity: 1, duration: 0.2 })
        .to(paths, { strokeDashoffset: 0, duration: 0.85, ease: 'power3.out', stagger: 0.1 }, 0);

      if (activeBlueprint === 'fit') {
        tl.to('.bp-fit-tick', { opacity: 0.75, duration: 0.15, stagger: 0.015 }, 0.15);
      }

      if (activeBlueprint === 'cv') {
        tl.fromTo(
          '#bp-shears-group',
          { x: 140, y: 540, rotation: -20 },
          { x: 720, y: 210, rotation: 15, duration: 0.9, ease: 'power2.out' },
          0
        )
          .to(
            '#bp-blade-a',
            { rotation: -14, transformOrigin: '0px 0px', yoyo: true, repeat: 3, duration: 0.14 },
            0.1
          )
          .to(
            '#bp-blade-b',
            { rotation: 14, transformOrigin: '0px 0px', yoyo: true, repeat: 3, duration: 0.14 },
            0.1
          );
      }
    }, svg);

    return () => {
      ctx.revert();
    };
  }, [activeBlueprint]);

  return (
    <div className="t-atelier-backdrop" aria-hidden="true">
      {/* Layer 0: Parallax Atelier SVG Pattern */}
      <div className="t-atelier-bg-pattern" ref={bgPatternRef}>
        <svg width="100%" height="100%">
          <defs>
            <pattern id="atelierLivingTile" width="480" height="480" patternUnits="userSpaceOnUse">
              <g
                transform="translate(24 38) rotate(-14) scale(0.38)"
                fill="none"
                stroke="var(--chalk)"
                strokeOpacity="0.08"
                strokeWidth="3.8"
              >
                <path d="M14,122 C40,122 70,52 150,40 C240,26 300,96 392,56 C430,40 470,34 506,30 C470,120 380,196 250,196 C150,196 60,190 28,168 C14,158 8,140 14,122Z" />
                <ellipse cx="170" cy="128" rx="34" ry="15" transform="rotate(-14 170 128)" />
                <ellipse cx="300" cy="128" rx="26" ry="11" transform="rotate(-6 300 128)" />
              </g>
              <g
                transform="translate(220 220) rotate(8)"
                fill="none"
                stroke="var(--chalk)"
                strokeOpacity="0.08"
                strokeWidth="1.3"
              >
                <path d="M0,0 L110,0 L110,75 L55,115 L0,75 Z" />
                <path
                  d="M8,8 L102,8 L102,71 L55,105 L8,71 Z"
                  stroke="var(--thread)"
                  strokeOpacity="0.16"
                  strokeDasharray="6 6"
                />
              </g>
              <g
                transform="translate(30 270) rotate(-6)"
                fill="none"
                stroke="var(--chalk)"
                strokeOpacity="0.08"
                strokeWidth="1.3"
              >
                <path d="M0,0 L56,0 C62,28 84,36 102,30 L102,135 L0,135 Z" />
                <line x1="42" y1="28" x2="42" y2="108" />
              </g>
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#atelierLivingTile)" />
        </svg>
      </div>

      {/* Layer 1: Canvas 2D Magnetic × Basting Marks */}
      <canvas ref={canvasRef} className="t-atelier-canvas" />

      {/* Layer 2: GSAP Feature-Reactive Blueprints */}
      <svg
        ref={blueprintSvgRef}
        className="t-atelier-blueprint-svg"
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
      >
        <g id="bp-jobs" opacity="0">
          <path
            className="bp-draw"
            d="M 160 720 Q 720 120 1280 720"
            fill="none"
            stroke="var(--kraft)"
            strokeWidth="2"
            strokeOpacity="0.45"
          />
          <path
            className="bp-draw"
            d="M 260 760 L 1180 760"
            fill="none"
            stroke="var(--chalk)"
            strokeWidth="1.2"
            strokeOpacity="0.28"
          />
        </g>

        <g id="bp-fit" opacity="0">
          <path
            className="bp-draw"
            d="M 380 650 A 340 340 0 0 1 1060 650"
            fill="none"
            stroke="var(--kraft)"
            strokeWidth="1.6"
            strokeOpacity="0.35"
          />
          <g>
            {fitTicks.map((t) => (
              <line
                key={t.index}
                className="bp-fit-tick"
                x1={t.x1}
                y1={t.y1}
                x2={t.x2}
                y2={t.y2}
                stroke={t.active ? 'var(--green)' : 'var(--chalk)'}
                strokeWidth={t.major ? 3 : 1.8}
                opacity="0"
              />
            ))}
          </g>
        </g>

        <g id="bp-cv" opacity="0">
          <path
            className="bp-draw"
            d="M 140 540 C 300 540 400 210 680 180 C 960 150 1080 390 1320 250"
            fill="none"
            stroke="var(--thread)"
            strokeWidth="2.4"
            strokeDasharray="10 8"
            strokeOpacity="0.55"
          />
          <g id="bp-shears-group" transform="translate(140, 540)">
            <circle cx="-12" cy="14" r="7" fill="none" stroke="var(--chalk)" strokeWidth="1.8" />
            <circle cx="12" cy="14" r="7" fill="none" stroke="var(--chalk)" strokeWidth="1.8" />
            <path
              id="bp-blade-a"
              d="M-7,9 L14,-18"
              stroke="var(--chalk)"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <path
              id="bp-blade-b"
              d="M7,9 L-14,-18"
              stroke="var(--chalk)"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </g>
        </g>

        <g id="bp-letter" opacity="0">
          <path
            className="bp-draw"
            d="M 200 620 C 380 400 540 730 720 510 C 900 310 1080 600 1260 400"
            fill="none"
            stroke="var(--thread)"
            strokeWidth="2.2"
            strokeOpacity="0.55"
          />
        </g>
      </svg>

      {/* Layer 3: Cursor Drafting Lamp */}
      <div className="t-atelier-lamp" />
    </div>
  );
};
