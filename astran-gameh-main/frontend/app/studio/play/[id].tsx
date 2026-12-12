// Ecranul vechi de test a fost inlocuit de app/play/[id].tsx. Ruta ramane doar pentru linkuri salvate.
import React from "react";
import { Redirect, useLocalSearchParams } from "expo-router";

export default function OldStudioPlay() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Redirect href={{ pathname: "/play/[id]", params: { id: String(id) } }} />;
}
