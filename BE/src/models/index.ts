import { User } from "./user.model";
import { Product } from "./product.model";
import { Order } from "./order.model";
import { OrderProduct } from "./orderProduct.model";
import { Cart } from "./cart.model";
import { CartProduct } from "./cartProduct.model";
import { Address } from "./address.model";
import { Review } from "./review.model";
import { ProductCategory } from "./category.model";
import { DiscountCode } from "./discountCode.model";
import { Outbox } from "./outbox.model";
import { OrderStatusHistory } from "./orderStatusHistory.model";
import { Promotion } from "./promotion.model";
import { DiscountRedemption } from "./discountRedemption.model";
import { Banner } from "./banner.model";
import { ProductOption } from "./productOption.model";
import { ProductOptionValue } from "./productOptionValue.model";
import { ProductVariant } from "./productVariant.model";
import { ProductVariantValue } from "./productVariantValue.model";
import { CategoryOptionTemplate } from "./categoryOptionTemplate.model";
import { CategoryOptionTemplateValue } from "./categoryOptionTemplateValue.model";
import { StockSheetImport } from "./stockSheetImport.model";

void Product;
void User;
void Cart;
void CartProduct;
void Order;
void OrderProduct;
void Address;
void Review;
void ProductCategory;
void DiscountCode;
void Outbox;
void Promotion;
void DiscountRedemption;
void Banner;
void ProductOption;
void ProductOptionValue;
void ProductVariant;
void ProductVariantValue;
void CategoryOptionTemplate;
void CategoryOptionTemplateValue;
void StockSheetImport;

CartProduct.belongsTo(Cart, { foreignKey: "cartId", onUpdate: "CASCADE" });
Cart.hasMany(CartProduct, { foreignKey: "cartId", onDelete: "CASCADE" });

CartProduct.belongsTo(Product, { foreignKey: "productId", as: "Product" });
Product.hasMany(CartProduct, { foreignKey: "productId", onDelete: "RESTRICT" });

Cart.belongsTo(User, { foreignKey: "userId", onDelete: "CASCADE" });
User.hasOne(Cart, { foreignKey: "userId" });

Order.belongsTo(User, { foreignKey: "userId", onDelete: "CASCADE" });
User.hasMany(Order, { foreignKey: "userId", onDelete: "CASCADE" });

OrderProduct.belongsTo(Product, { foreignKey: "productId" });
Product.hasMany(OrderProduct, {
    foreignKey: "productId",
    onDelete: "Restrict",
});

OrderProduct.belongsTo(Order, { foreignKey: "orderId" });
Order.hasMany(OrderProduct, { foreignKey: "orderId", onDelete: "CASCADE" });

Address.belongsTo(User, { foreignKey: "userId" });
User.hasMany(Address, { foreignKey: "userId", onDelete: "CASCADE" });

Review.belongsTo(Product, { foreignKey: "productId" });
Product.hasMany(Review, { foreignKey: "productId", as: "reviews" });

Review.belongsTo(User, { foreignKey: "userId" });
User.hasMany(Review, { foreignKey: "userId" });

Review.belongsTo(Order, { foreignKey: "orderId" });
Order.hasMany(Review, { foreignKey: "orderId" });

Product.belongsTo(ProductCategory, { foreignKey: "productCategoryId", as: "ProductCategory" });
ProductCategory.hasMany(Product, { foreignKey: "productCategoryId", as: "Products" });

// Explicit CASCADE: userId is nullable (shared codes) and the default SET NULL rule would be re-added by
// sync({ alter: true }) before the column becomes nullable, which MySQL/MariaDB reject.
DiscountCode.belongsTo(User, { foreignKey: "userId", onDelete: "CASCADE" });
User.hasMany(DiscountCode, { foreignKey: "userId", onDelete: "CASCADE" });

Order.belongsTo(DiscountCode, { foreignKey: "discountCodeId", as: "DiscountCode" });

Cart.belongsTo(DiscountCode, { foreignKey: "discountCodeId", as: "CartDiscount" });

OrderStatusHistory.belongsTo(Order, { foreignKey: "orderId", onDelete: "CASCADE" });
Order.hasMany(OrderStatusHistory, { foreignKey: "orderId", as: "statusHistory" });

// Promotions (see PROMOTIONS-PLAN.md). RESTRICT: a promotion with codes is archived, never deleted,
// so usage history and order references stay intact.
DiscountCode.belongsTo(Promotion, { foreignKey: "promotionId", as: "Promotion", onDelete: "RESTRICT" });
Promotion.hasMany(DiscountCode, { foreignKey: "promotionId", as: "codes" });

DiscountRedemption.belongsTo(Promotion, { foreignKey: "promotionId", onDelete: "RESTRICT" });
Promotion.hasMany(DiscountRedemption, { foreignKey: "promotionId", as: "redemptions" });
DiscountRedemption.belongsTo(DiscountCode, { foreignKey: "discountCodeId", onDelete: "CASCADE" });
DiscountRedemption.belongsTo(Order, { foreignKey: "orderId", onDelete: "CASCADE" });
Order.hasOne(DiscountRedemption, { foreignKey: "orderId", as: "redemption" });
DiscountRedemption.belongsTo(User, { foreignKey: "userId", onDelete: "CASCADE" });

// Banners (PROMOTIONS-PLAN.md Stage 7). Deleting a promotion (only possible if never used) or a
// category unlinks the banner instead of blocking the delete.
Banner.belongsTo(Promotion, { foreignKey: "promotionId", as: "Promotion", onDelete: "SET NULL" });
Banner.belongsTo(ProductCategory, { foreignKey: "ctaCategoryId", as: "CtaCategory", onDelete: "SET NULL" });

// Product options and variants (PRODUCT-VARIANTS-PLAN-PART1.md). Each relation is declared with the same
// options on both sides (see MIGRATIONS-PLAN.md Phase 4.2).
//   options / values: belong to the product, removed with it.
//   variants: RESTRICT, they are referenced by cart and order lines (archived, never deleted once ordered).
//   variant values: removed with the variant; a value used by a variant cannot be deleted (archived instead).
Product.hasMany(ProductOption, { foreignKey: "productId", as: "options", onDelete: "CASCADE" });
ProductOption.belongsTo(Product, { foreignKey: "productId", onDelete: "CASCADE" });

ProductOption.hasMany(ProductOptionValue, { foreignKey: "optionId", as: "values", onDelete: "CASCADE" });
ProductOptionValue.belongsTo(ProductOption, { foreignKey: "optionId", as: "option", onDelete: "CASCADE" });

Product.hasMany(ProductVariant, { foreignKey: "productId", as: "variants", onDelete: "RESTRICT" });
ProductVariant.belongsTo(Product, { foreignKey: "productId", as: "Product", onDelete: "RESTRICT" });

ProductVariant.hasMany(ProductVariantValue, { foreignKey: "variantId", as: "variantValues", onDelete: "CASCADE" });
ProductVariantValue.belongsTo(ProductVariant, { foreignKey: "variantId", onDelete: "CASCADE" });

ProductOptionValue.hasMany(ProductVariantValue, { foreignKey: "optionValueId", as: "variantValues", onDelete: "RESTRICT" });
ProductVariantValue.belongsTo(ProductOptionValue, { foreignKey: "optionValueId", as: "optionValue", onDelete: "RESTRICT" });

// Cart and order lines point to the variant (and keep productId for product-level queries). RESTRICT:
// a variant that is in a cart or an order is archived, never deleted.
CartProduct.belongsTo(ProductVariant, { foreignKey: "variantId", as: "Variant", onDelete: "RESTRICT" });
ProductVariant.hasMany(CartProduct, { foreignKey: "variantId", onDelete: "RESTRICT" });

OrderProduct.belongsTo(ProductVariant, { foreignKey: "variantId", as: "Variant", onDelete: "RESTRICT" });
ProductVariant.hasMany(OrderProduct, { foreignKey: "variantId", onDelete: "RESTRICT" });

// Category option templates (PRODUCT-VARIANTS-PLAN-PART2.md Phase 1): belong to the category, removed with it.
// Products copy them, so nothing else references a template.
ProductCategory.hasMany(CategoryOptionTemplate, { foreignKey: "categoryId", as: "optionTemplates", onDelete: "CASCADE" });
CategoryOptionTemplate.belongsTo(ProductCategory, { foreignKey: "categoryId", onDelete: "CASCADE" });

CategoryOptionTemplate.hasMany(CategoryOptionTemplateValue, { foreignKey: "templateId", as: "values", onDelete: "CASCADE" });
CategoryOptionTemplateValue.belongsTo(CategoryOptionTemplate, { foreignKey: "templateId", as: "template", onDelete: "CASCADE" });
