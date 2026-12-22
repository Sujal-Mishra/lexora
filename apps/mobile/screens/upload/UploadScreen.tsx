import React from "react";
import { SafeAreaView, View, Text, TouchableOpacity } from "react-native";
import { Header } from "../../components/Header";
import { Colors } from "../../constants/theme";
import type { LegalDocument } from "../../types";

export const UploadScreen: React.FC<{ onUploadSuccess: (doc: LegalDocument) => void; onBack: () => void }> = ({ onBack }) => (
  <SafeAreaView style={{ flex: 1, backgroundColor: Colors.warmIvory }}>
    <Header title="Document Ingest" />
    <View style={{ padding: 24, gap: 16 }}>
      <Text style={{ fontSize: 23, fontWeight: "600" }}>Upload documents</Text>
      <Text style={{ lineHeight: 22 }}>Native file selection is not available yet. Upload a document using the web application. Your documents will appear here when you sign in to the same chambers.</Text>
      <TouchableOpacity onPress={onBack}><Text style={{ color: Colors.burntTerracotta }}>Back to workspace</Text></TouchableOpacity>
    </View>
  </SafeAreaView>
);
