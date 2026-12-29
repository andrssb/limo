import { useEffect } from "react";

// O texto da política vive só em public/privacidade.html. Esta rota atende os
// links internos do site e leva para lá, para não existir uma segunda versão.
export default function PrivacyPolicy() {
  useEffect(() => { window.location.replace("/privacidade.html"); }, []);
  return null;
}
