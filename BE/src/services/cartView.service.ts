import { Cart } from "../models/cart.model";
import { CartProduct } from "../models/cartProduct.model";
import { computeCartTotals, toApiTotals } from "./cartTotals.service";
import { describeDiscount, evaluateCode, findCodeById } from "./promotions/promotion.service";
import { loadVariantDetails, PublicVariantDetails, toPublicVariant } from "./catalog/productView";

export type CartItem = PublicVariantDetails & { lineId: number; quantity: number };

// The cart as the customer sees it: items, the attached code (applied or why not) and the totals.
// Uses the same evaluation as checkout, so these totals are what Stripe will charge.
export async function loadCartView(userId: number) {
    // Every customer has a cart; create it if the row is missing (e.g. older accounts)
    const [userCart] = await Cart.findOrCreate({ where: { userId } });

    const lines = await CartProduct.findAll({ where: { cartId: userCart.id }, order: [["id", "ASC"]] });
    const details = await loadVariantDetails(lines.map((l) => l.variantId));

    // One line per variant: price, stock, label and image are the variant's; isActive = product,
    // category and variant active and not archived. Never the supply price (toPublicVariant).
    const items: CartItem[] = lines
        .filter((l) => details.has(l.variantId)) // variants are never deleted while in a cart (RESTRICT)
        .map((l) => ({ lineId: l.id, quantity: l.quantity, ...toPublicVariant(details.get(l.variantId)!) }));

    const code = userCart.discountCodeId ? await findCodeById(userCart.discountCodeId) : null;
    // ignoreOwnPending: an unpaid checkout of this customer does not make their code look used (see usageCounts)
    const evaluated = code ? await evaluateCode(code, userId, items, { ignoreOwnPending: true }) : null;
    const applies = evaluated?.evaluation.eligible === true;

    // Single source of truth for the money shown in the cart and charged at checkout
    const totals = toApiTotals(computeCartTotals(items, applies ? evaluated.terms : null));
    return { cart: userCart, items, discount: evaluated ? describeDiscount(evaluated) : null, totals, evaluated };
}
