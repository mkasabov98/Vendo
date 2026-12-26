// Campaign banner backgrounds (PROMOTIONS-PLAN.md Stage 7). Admins pick one of these instead of free
// colours, so the text is always readable: for every preset the headline, subtext and button reach
// WCAG AA contrast (>= 4.5:1) against EVERY colour stop of the gradient (checked with a script:
// lowest is 5.02). The keys must match BANNER_BACKGROUNDS in BE/src/models/banner.model.ts.
export interface BannerBackground {
    key: string;
    label: string;
    stops: string[];
    text: string;
    subtext: string;
    buttonBg: string;
    buttonText: string;
}

export const BANNER_BACKGROUNDS: BannerBackground[] = [
    { key: "brand", label: "Brand", stops: ["#881337", "#9f1239", "#be123c"], text: "#ffffff", subtext: "#ffe4e6", buttonBg: "#ffffff", buttonText: "#9f1239" },
    { key: "midnight", label: "Midnight", stops: ["#0f172a", "#1e293b", "#1e3a8a"], text: "#ffffff", subtext: "#cbd5e1", buttonBg: "#ffffff", buttonText: "#1e3a8a" },
    { key: "christmas", label: "Christmas", stops: ["#052e16", "#14532d", "#166534"], text: "#ffffff", subtext: "#dcfce7", buttonBg: "#fef2f2", buttonText: "#991b1b" },
    { key: "blackfriday", label: "Black Friday", stops: ["#09090b", "#18181b", "#27272a"], text: "#facc15", subtext: "#e4e4e7", buttonBg: "#facc15", buttonText: "#09090b" },
    { key: "spring", label: "Spring", stops: ["#fdf2f8", "#fce7f3", "#dcfce7"], text: "#14532d", subtext: "#365314", buttonBg: "#15803d", buttonText: "#ffffff" },
    { key: "summer", label: "Summer", stops: ["#fef3c7", "#fde68a", "#fdba74"], text: "#431407", subtext: "#7c2d12", buttonBg: "#9a3412", buttonText: "#ffffff" },
    { key: "autumn", label: "Autumn", stops: ["#7c2d12", "#9a3412", "#92400e"], text: "#ffffff", subtext: "#ffedd5", buttonBg: "#fff7ed", buttonText: "#7c2d12" },
    { key: "minimal", label: "Minimal", stops: ["#ffffff", "#f8fafc", "#e2e8f0"], text: "#0f172a", subtext: "#475569", buttonBg: "#0f172a", buttonText: "#ffffff" },
];

export const bannerBackground = (key: string): BannerBackground => BANNER_BACKGROUNDS.find((b) => b.key === key) ?? BANNER_BACKGROUNDS[0];
