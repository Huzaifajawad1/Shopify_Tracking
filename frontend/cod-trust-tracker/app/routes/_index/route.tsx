import type { LoaderFunctionArgs } from "react-router";
import { redirect, Form, useLoaderData } from "react-router";

import { login } from "../../shopify.server";

import styles from "./styles.module.css";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);

  if (url.searchParams.get("shop")) {
    throw redirect(`/app?${url.searchParams.toString()}`);
  }

  return { showForm: Boolean(login) };
};

export default function App() {
  const { showForm } = useLoaderData<typeof loader>();

  return (
    <main className={styles.index}>
      <div className={styles.content}>
        <h1 className={styles.heading}>Pakistan Shopify Operations</h1>
        <p className={styles.text}>
          Manage orders, couriers, returns, and payouts in Shopify.
        </p>
        {showForm && (
          <Form className={styles.form} method="post" action="/auth/login">
            <label className={styles.label}>
              <span>Shop domain</span>
              <input className={styles.input} type="text" name="shop" placeholder="your-store.myshopify.com" autoCapitalize="off" autoComplete="off" required />
            </label>
            <button className={styles.button} type="submit">
              Open in Shopify
            </button>
          </Form>
        )}
      </div>
    </main>
  );
}
