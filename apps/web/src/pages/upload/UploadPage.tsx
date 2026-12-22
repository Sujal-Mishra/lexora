import {Link} from "react-router-dom";
import {ArrowLeft} from "lucide-react";
import {UploadDropzone} from "../../components/organisms/UploadDropzone";
import {PageHeading} from "../../components/molecules/Editorial";
export function UploadPage(){return <div className="lx-page lx-page-narrow"><Link to="/documents" className="lx-link"><ArrowLeft size={14}/> Repository</Link><PageHeading kicker="New record" title="Upload a document." description="Add one legal file to your chambers. Extracted text and a brief will be prepared when processing completes."/><UploadDropzone/><p className="lx-notice">Only upload files your chambers is authorized to process. Review extracted information against the original document.</p></div>}
export const Upload=UploadPage;