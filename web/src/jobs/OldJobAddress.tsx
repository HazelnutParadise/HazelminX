import { Navigate, useParams } from "react-router";
import { jobHref } from "./paths";

/** /jobs/<id> was once written as a job's address: it opens the same job over 活動. */
export function OldJobAddress() {
  const { id = "" } = useParams();
  return <Navigate to={jobHref(id)} replace />;
}
