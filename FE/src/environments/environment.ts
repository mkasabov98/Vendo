export const environment = {
    production: false,
    // Error reports (Sentry). Empty = nothing is loaded or sent. A DSN is public, not a secret.
    SENTRY_DSN: "",
    apiUrl: "http://localhost:3000/app",
    // apiUrl: "http://192.168.100.3:3000/app", // mobile testing: run 'ng serve --host 0.0.0.0' in FE folder
    STRIPE_PUBLISHABLE_KEY: "pk_test_51ScNwmGY0NYtZ6EuG5Hats0KhuMdAF7gkuKN1moXI37HYa0WKqY2Y1yo0qvYXLdTzEhECRunmtC5f5MA9SlqgBWp00prkUYbpZ",
};
