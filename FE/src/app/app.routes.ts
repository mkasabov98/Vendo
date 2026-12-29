import { Routes } from '@angular/router';
import { HomePage } from './storefront/home-page/home-page.component';
import { userGuard } from './shared/guards/user.guard';
import { adminGuard } from './shared/guards/admin.guard';
import { nonAdminGuard } from './shared/guards/non-admin.guard';
import { LayoutComponent } from './storefront/layout/layout.component';
import { cartGuard } from './shared/guards/cart.guard';

export const routes: Routes = [
    {
        path: 'vendo',
        component: LayoutComponent,
        canActivate: [nonAdminGuard],
        children: [
            {
                path: '',
                component: HomePage
            },
            // Loaded on demand (like /admin): the home page (the listing) stays the only page in the initial bundle
            {
                path: 'product/:id',
                loadComponent: () => import('./storefront/product-page/product-page.component').then(m => m.ProductPageComponent)
            },
            {
                path: 'cart',
                loadComponent: () => import('./storefront/cart/cart.component').then(m => m.CartComponent),
                canActivate: [cartGuard]
            },
            {
                path: 'profile',
                loadComponent: () => import('./storefront/profile/profile.component').then(m => m.ProfileComponent),
                canActivate: [userGuard]
            }
        ],
    },
    {
        path: 'admin',
        canActivate: [adminGuard],
        loadChildren: () => import('./admin/admin.routes').then(m => m.adminRoutes)
    },
    {
        path: '**',
        redirectTo: 'vendo',
        pathMatch: 'full',
    },
];
