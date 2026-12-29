// Neutral product image placeholder (inline SVG, no request): an external placeholder fails exactly when
// images fail to load (offline, blocked). Used by the product card and the product page.
export const PLACEHOLDER_IMAGE =
    "data:image/svg+xml;charset=utf-8," +
    encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#f1f5f9"/><path d="M30 66l14-18 10 12 8-9 12 15z" fill="#cbd5e1"/><circle cx="62" cy="38" r="6" fill="#cbd5e1"/></svg>',
    );

// (error) handler for <img>: swaps in the placeholder once (no loop if the placeholder itself failed)
export function usePlaceholder(event: Event): void {
    const img = event.target as HTMLImageElement;
    if (!img.src.startsWith("data:")) img.src = PLACEHOLDER_IMAGE;
}
