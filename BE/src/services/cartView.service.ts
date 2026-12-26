import { Cart } from "../models/cart.model";
import { CartProduct } from "../models/cartProduct.model";
import { Product } from "../models/product.model";
import { ProductCategory } from "../models/category.model";
import { computeCartTotals, toApiTotals } from "./cartTotals.service";
import { describeDiscount, evaluateCode, findCodeById } from "./promotions/promotion.service";

// The cart as the customer sees it: items, the attached code (applied or why not) and the totals.
// Uses the same evaluation as checkout, so these totals are what Stripe will charge.
export async function loadCartView(userId: number) {
    // Every customer has a cart; create it if the row is missing (e.g. older accounts)
    const [userCart] = await Cart.findOrCreate({ where: { userId } });

    const cartProducts = await CartProduct.findAll({
        where: { cartId: userCart.id },
        include: [
            {
                model: Product,
                as: "Product",
                attributes: ["name", "finalPrice", "imageUrl", "stock", "starReview", "isActive"],
                include: [
                    {
                        model: ProductCategory,
                        as: "ProductCategory",
                        attributes: ["categoryName"],
                    },
                ],
            },
        ],
    });

    const items = cartProducts.map((x) => ({
        productId: x.productId,
        quantity: x.quantity,
        stock: x.Product.stock,
        starReview: x.Product.starReview,
        name: x.Product!.name,
        price: x.Product!.finalPrice,
        imageUrl: x.Product!.imageUrl,
        category: x.Product!.ProductCategory.categoryName,
        isActive: x.Product!.isActive,
    }));

    const code = userCart.discountCodeId ? await findCodeById(userCart.discountCodeId) : null;
    // ignoreOwnPending: an unpaid checkout of this customer does not make their code look used (see usageCounts)
    const evaluated = code ? await evaluateCode(code, userId, items, { ignoreOwnPending: true }) : null;
    const applies = evaluated?.evaluation.eligible === true;

    // Single source of truth for the money shown in the cart and charged at checkout
    const totals = toApiTotals(computeCartTotals(items, applies ? evaluated.terms : null));
    return { cart: userCart, items, discount: evaluated ? describeDiscount(evaluated) : null, totals, evaluated };
}

