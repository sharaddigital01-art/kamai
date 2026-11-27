import { PartnersClient } from "@/components/PartnersClient";

export const revalidate = 300;

export const metadata = {
  title: "Partner Brands | Kamai Karo",
  description:
    "Explore partner brands across fashion, electronics, beauty, grocery, and travel to earn cashback and commission on every share.",
};

export default function PartnersPage() {
  return <PartnersClient />;
}
