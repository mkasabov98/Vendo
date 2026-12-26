// GET /app/banners/current — the one campaign banner to show, texts already filled in by the backend
export interface PublicBanner {
    id: number;
    version: number; // changes when the banner is edited (a closed banner shows again after an edit)
    headline: string;
    subtext: string | null;
    backgroundKey: string;
    code: string | null; // shared promotion code (Copy / Apply to cart)
    cta: { label: string; categoryId: number } | null;
    endsAt: string | null;
    showCountdown: boolean;
}
