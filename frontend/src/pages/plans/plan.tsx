import { useParams } from "react-router";

import { PlanDetailPage } from "@/features/plans/components/plan-detail-page";

export default function PlanRoute() {
  const { planId } = useParams();
  if (!planId) return null;
  return <PlanDetailPage key={planId} planId={planId} />;
}
