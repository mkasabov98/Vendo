import { Component, Input, OnChanges, SimpleChanges } from "@angular/core";
import { DatePipe, DecimalPipe } from "@angular/common";
import { FormControl, FormGroup, FormsModule, ReactiveFormsModule, Validators } from "@angular/forms";
import { take } from "rxjs";
import { ButtonModule } from "primeng/button";
import { SkeletonModule } from "primeng/skeleton";
import { RatingModule } from "primeng/rating";
import { ProgressBarModule } from "primeng/progressbar";
import { AvatarModule } from "primeng/avatar";
import { DividerModule } from "primeng/divider";
import { FloatLabelModule } from "primeng/floatlabel";
import { TextareaModule } from "primeng/textarea";
import { ReviewService } from "../services/review.service";
import { ToastService } from "../../shared/services/toast.service";
import { productDetail } from "../models/products.models";
import { productReview } from "../models/review.models";
import { loggedUser } from "../../auth/models/auth.models";
import { NO_USER } from "../../shared/constants/constants";
import { LoadErrorComponent } from "../../shared/components/load-error/load-error.component";
import { failureText } from "../../shared/errors/failure";

// The reviews section of the product page (moved out of ProductPageComponent with the page redesign, no change
// in behaviour): rating overview, reviews, write / edit form. Loads the reviews of `product` whenever the
// product changes and keeps the product's rating (reviewsCount, starReview) in step, as the page header shows it.
@Component({
    selector: "app-product-reviews",
    standalone: true,
    imports: [
        DatePipe,
        DecimalPipe,
        FormsModule,
        ReactiveFormsModule,
        ButtonModule,
        SkeletonModule,
        RatingModule,
        ProgressBarModule,
        AvatarModule,
        DividerModule,
        FloatLabelModule,
        TextareaModule,
        LoadErrorComponent,
    ],
    templateUrl: "./product-reviews.component.html",
    styleUrl: "./product-reviews.component.scss",
})
export class ProductReviewsComponent implements OnChanges {
    @Input({ required: true }) product!: productDetail;
    @Input() loggedUser: loggedUser = NO_USER;

    public readonly NO_USER = NO_USER;
    public reviews: productReview[] = [];
    public hasReviewed: boolean | null = null;
    public canReview: boolean | null = null;
    public loadingReviews = true;
    public reviewsError: string | null = null;
    public submittingReview = false;
    public editingReview = false;

    public reviewForm = new FormGroup({
        starReview: new FormControl<number | null>(null, [Validators.required]),
        reviewText: new FormControl<string>(""),
    });

    constructor(
        private reviewService: ReviewService,
        private toastService: ToastService,
    ) {}

    ngOnChanges(changes: SimpleChanges) {
        const before = changes["product"]?.previousValue as productDetail | undefined;
        if (changes["product"] && this.product && before?.id !== this.product.id) this.reload();
    }

    // Also the page's "Try again"
    reload() {
        if (this.product) this.loadReviews(this.product.id);
    }

    retry() {
        this.reload();
    }

    private loadReviews(id: number) {
        this.loadingReviews = true;
        this.reviewsError = null;
        this.reviewService
            .getReviews(id)
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.reviews = res.reviews;
                    this.hasReviewed = res.hasReviewed;
                    this.canReview = res.canReview;

                    if (this.product?.id === id) {
                        this.product.reviewsCount = res.reviews.length;
                        this.product.starReview = res.reviews.length ? res.reviews.reduce((sum, r) => sum + r.starReview, 0) / res.reviews.length : null;
                    }

                    if (this.hasReviewed) {
                        const mine = this.reviews.find((r) => r.isOwn);
                        if (mine) this.reviewForm.patchValue({ starReview: mine.starReview, reviewText: mine.review ?? "" });
                    }
                    this.loadingReviews = false;
                },
                error: (err) => {
                    this.loadingReviews = false;
                    this.reviewsError = failureText(err);
                },
            });
    }

    get myReview(): productReview | undefined {
        return this.reviews.find((r) => r.isOwn);
    }

    get ratingBreakdown(): { stars: number; count: number; percentage: number }[] {
        return [5, 4, 3, 2, 1].map((stars) => {
            const count = this.reviews.filter((r) => Math.round(r.starReview) === stars).length;
            return { stars, count, percentage: this.reviews.length ? Math.round((count / this.reviews.length) * 100) : 0 };
        });
    }

    submitReview() {
        if (this.reviewForm.invalid || this.submittingReview) return;
        const { starReview, reviewText } = this.reviewForm.value;
        this.submittingReview = true;

        const obs = this.hasReviewed
            ? this.reviewService.updateReview(this.myReview!.id, starReview!, reviewText || null)
            : this.reviewService.createReview(this.product.id, starReview!, reviewText || null);

        obs.pipe(take(1)).subscribe({
            next: () => {
                this.toastService.show(this.hasReviewed ? "Review updated!" : "Review submitted!", "success");
                this.editingReview = false;
                this.submittingReview = false;
                this.reload();
            },
            error: (err) => {
                this.toastService.show(err.error?.message ?? "Failed to submit review", "warn");
                this.submittingReview = false;
            },
        });
    }
}
