import React, { useEffect, useState } from "react";
import { SafeAreaView, ScrollView, View, Text, TouchableOpacity } from "react-native";
import { Colors } from "../../constants/theme";
import { Header } from "../../components/Header";
import { summariesApi, type StoredSummary } from "../../services/summariesApi";

export const SummaryScreen: React.FC<{ summaryId: string; onBack: () => void; onOpenViewer: (id: string) => void }> =
  ({ summaryId, onBack, onOpenViewer }) => {
    const [summary, setSummary] = useState<StoredSummary>();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    useEffect(() => {
      let active = true;
      setLoading(true); setSummary(undefined); setError("");
      summariesApi.getSummaryByDocId(summaryId).then((result) => { if (active) setSummary(result); })
        .catch(() => { if (active) setError("Could not load brief."); })
        .finally(() => { if (active) setLoading(false); });
      return () => { active = false; };
    }, [summaryId]);
    return <SafeAreaView style={{ flex: 1, backgroundColor: Colors.warmIvory }}>
      <Header title="Intelligence Brief" />
      <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
        <TouchableOpacity onPress={onBack}><Text style={{ color: Colors.burntTerracotta }}>Back to documents</Text></TouchableOpacity>
        {loading ? <Text>Loading brief…</Text> : !summary ? <Text>{error || "No brief is available for this document."}</Text> :
          <View style={{ gap: 12 }}>
            <Text style={{ fontSize: 25, fontWeight: "600" }}>{summary.title}</Text>
            <TouchableOpacity onPress={() => onOpenViewer(summary.documentId)}><Text style={{ color: Colors.burntTerracotta }}>Open document</Text></TouchableOpacity>
            <Text style={{ fontSize: 18, fontWeight: "600" }}>Executive summary</Text>
            <Text style={{ lineHeight: 22 }}>{summary.executiveSummary || summary.summaryText}</Text>
            <Text style={{ fontSize: 18, fontWeight: "600" }}>Extracted takeaways</Text>
            {summary.keyTakeaways.map((item, index) => <Text key={index} style={{ lineHeight: 22 }}>{item}</Text>)}
            <Text style={{ fontSize: 18, fontWeight: "600" }}>Extracted text</Text>
            <Text style={{ lineHeight: 22 }}>{summary.summaryText}</Text>
          </View>}
      </ScrollView>
    </SafeAreaView>;
  };
