import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  TextInput,
  StyleSheet,
  SafeAreaView,
} from 'react-native';
import { Colors } from '../../constants/theme';
import { Header } from '../../components/Header';
import { documentsApi } from '../../services/documentsApi';
import type { LegalDocument } from '../../types';

export const DocumentViewerScreen: React.FC<{
  documentId: string;
  onBack: () => void;
  onNavigateToSummary: (id: string) => void;
}> = ({ documentId, onBack, onNavigateToSummary }) => {
  const [doc, setDoc] = useState<LegalDocument>();
  const [loading, setLoading] = useState(true);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoomLevel, setZoomLevel] = useState(100);
  const [searchInDoc, setSearchInDoc] = useState('');
  useEffect(() => {
    let active = true; setLoading(true); setDoc(undefined);
    documentsApi.getDocumentById(documentId).then((result) => { if (active) setDoc(result); })
      .catch(() => {}).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [documentId]);
  if (!doc) return <SafeAreaView style={styles.safeArea}><Header title="Folio Reader" /><Text style={{padding: 20}}>{loading ? 'Loading…' : 'Document unavailable.'}</Text><TouchableOpacity onPress={onBack}><Text style={{padding: 20}}>Back</Text></TouchableOpacity></SafeAreaView>;
  const totalPages = doc.pages || 1;

  return (
    <SafeAreaView style={styles.safeArea}>
      <Header title="Folio Reader" />

      {/* Reader Sub-bar */}
      <View style={styles.subBar}>
        <TouchableOpacity style={styles.backButton} onPress={onBack}>
          <Text style={styles.backIcon}>â†</Text>
          <Text style={styles.backLabel}>REPOSITORY</Text>
        </TouchableOpacity>

        {/* Pager */}
        <View style={styles.pager}>
          <TouchableOpacity
            onPress={() => setCurrentPage((p) => Math.max(1, p - 1))}
            disabled={currentPage <= 1}
            style={styles.pagerArrow}
          >
            <Text style={styles.pagerArrowText}>â€¹</Text>
          </TouchableOpacity>
          <Text style={styles.pagerText}>
            <Text style={styles.pagerCurrent}>{String(currentPage).padStart(2, '0')}</Text> / {totalPages}
          </Text>
          <TouchableOpacity
            onPress={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
            disabled={currentPage >= totalPages}
            style={styles.pagerArrow}
          >
            <Text style={styles.pagerArrowText}>â€º</Text>
          </TouchableOpacity>
        </View>

        {/* Zoom Controls */}
        <View style={styles.zoomControl}>
          <TouchableOpacity onPress={() => setZoomLevel((z) => Math.max(80, z - 10))}>
            <Text style={styles.zoomBtn}>âˆ’</Text>
          </TouchableOpacity>
          <Text style={styles.zoomText}>{zoomLevel}%</Text>
          <TouchableOpacity onPress={() => setZoomLevel((z) => Math.min(140, z + 10))}>
            <Text style={styles.zoomBtn}>ï¼‹</Text>
          </TouchableOpacity>
        </View>

        {/* Jump to AI Brief */}
        <TouchableOpacity
          style={styles.aiBriefButton}
          onPress={() => onNavigateToSummary(doc.id)}
        >
          <Text style={styles.aiBriefText}>Brief âœ¨</Text>
        </TouchableOpacity>
      </View>

      {/* In-Document Quick Search */}
      <View style={styles.docSearchStrip}>
        <Text style={styles.searchIcon}>ðŸ”</Text>
        <TextInput
          style={styles.docSearchInput}
          placeholder="Search within folio (e.g. patent illegality)..."
          placeholderTextColor={Colors.mutedBrown}
          value={searchInDoc}
          onChangeText={setSearchInDoc}
        />
        {searchInDoc.length > 0 && (
          <TouchableOpacity onPress={() => setSearchInDoc('')}>
            <Text style={styles.clearSearch}>âœ•</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Metadata Banner */}
      <View style={styles.metaBanner}>
        <Text style={styles.metaText} numberOfLines={1}>
          <Text style={styles.metaBold}>Forum:</Text> {doc.courtName} â€¢ {doc.date}
        </Text>
      </View>

      {/* Vertical Document Folio Reader */}
      <ScrollView
        style={styles.folioScroll}
        contentContainerStyle={styles.folioContainer}
        showsVerticalScrollIndicator={true}
      >
        <View
          style={[
            styles.folioSheet,
            { transform: [{ scale: zoomLevel / 100 }] },
          ]}
        >
          {/* Folio Formal Court Header */}
          <View style={styles.courtHeader}>
            <Text style={styles.courtSupreme}>{doc.courtName.toUpperCase()}</Text>
            <Text style={styles.courtJurisdiction}>EXTRAORDINARY APPELLATE JURISDICTION</Text>
            <Text style={styles.caseNumber}>{doc.title.toUpperCase()}</Text>
            <Text style={styles.statutoryCitation}>{doc.caseNumber}</Text>
          </View>

          <View style={styles.paragraphs}>
            <Text style={styles.paragraphText}>{doc.ocrText || 'Extracted text is unavailable.'}</Text>
          </View>

          <View style={styles.folioFooter}>
            <Text style={styles.folioFooterLeft}>Folio Page {currentPage} of {totalPages}</Text>
            <Text style={styles.folioFooterRight}>Lexora</Text>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: Colors.warmIvory,
  },
  subBar: {
    height: 48,
    backgroundColor: Colors.surfaceContainerLow,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border,
  },
  backButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  backIcon: {
    fontSize: 14,
    color: Colors.burntTerracotta,
  },
  backLabel: {
    fontSize: 9,
    fontWeight: '700',
    color: Colors.burntTerracotta,
    letterSpacing: 0.8,
  },
  pager: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.surfaceContainerLowest,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  pagerArrow: {
    paddingHorizontal: 4,
  },
  pagerArrowText: {
    fontSize: 16,
    color: Colors.mutedBrown,
    fontWeight: '700',
  },
  pagerText: {
    fontSize: 11,
    fontFamily: 'monospace',
    color: Colors.ink,
    marginHorizontal: 4,
  },
  pagerCurrent: {
    color: Colors.burntTerracotta,
    fontWeight: '700',
  },
  zoomControl: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.surfaceContainer,
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderWidth: 1,
    borderColor: Colors.border,
    gap: 4,
  },
  zoomBtn: {
    fontSize: 12,
    color: Colors.ink,
    fontWeight: '700',
    paddingHorizontal: 2,
  },
  zoomText: {
    fontSize: 10,
    fontFamily: 'monospace',
    color: Colors.ink,
  },
  aiBriefButton: {
    backgroundColor: Colors.burntTerracotta,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 4,
  },
  aiBriefText: {
    fontSize: 10,
    fontWeight: '700',
    color: Colors.warmWhite,
  },
  docSearchStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.surfaceContainerLowest,
    paddingHorizontal: 12,
    height: 36,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border,
  },
  searchIcon: {
    fontSize: 12,
    marginRight: 6,
  },
  docSearchInput: {
    flex: 1,
    fontSize: 11,
    color: Colors.ink,
    height: '100%',
  },
  clearSearch: {
    fontSize: 12,
    color: Colors.mutedBrown,
  },
  metaBanner: {
    backgroundColor: Colors.surfaceContainer,
    paddingHorizontal: 14,
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border,
  },
  metaText: {
    fontSize: 10,
    fontFamily: 'monospace',
    color: Colors.mutedBrown,
  },
  metaBold: {
    fontWeight: '700',
    color: Colors.ink,
  },
  folioScroll: {
    flex: 1,
    backgroundColor: Colors.softStone,
  },
  folioContainer: {
    padding: 12,
    paddingBottom: 40,
    alignItems: 'center',
  },
  folioSheet: {
    width: '100%',
    backgroundColor: Colors.surfaceContainerLowest,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Colors.border,
    padding: 18,
    shadowColor: Colors.espresso,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  courtHeader: {
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: Colors.border,
    paddingBottom: 14,
    marginBottom: 14,
  },
  courtSupreme: {
    fontSize: 11,
    fontFamily: 'monospace',
    fontWeight: '700',
    letterSpacing: 1,
    color: Colors.burntTerracotta,
  },
  courtJurisdiction: {
    fontSize: 9,
    fontFamily: 'monospace',
    color: Colors.mutedBrown,
    marginTop: 2,
    letterSpacing: 0.5,
  },
  caseNumber: {
    fontFamily: 'serif',
    fontSize: 13,
    fontWeight: '700',
    color: Colors.ink,
    marginTop: 6,
    textAlign: 'center',
  },
  statutoryCitation: {
    fontSize: 10,
    color: Colors.mutedBrown,
    fontStyle: 'italic',
    marginTop: 2,
  },
  partiesBox: {
    backgroundColor: Colors.surfaceContainerLow,
    borderRadius: 6,
    padding: 10,
    borderWidth: 1,
    borderColor: Colors.border,
    marginBottom: 14,
  },
  partyText: {
    fontSize: 11,
    color: Colors.ink,
  },
  bold: {
    fontWeight: '700',
  },
  vsText: {
    fontSize: 9,
    fontFamily: 'monospace',
    color: Colors.mutedBrown,
    marginVertical: 2,
  },
  paragraphs: {
    gap: 12,
  },
  paragraphText: {
    fontFamily: 'serif',
    fontSize: 13,
    lineHeight: 20,
    color: Colors.ink,
  },
  paraNo: {
    fontSize: 11,
    fontFamily: 'monospace',
    fontWeight: '700',
    color: Colors.burntTerracotta,
  },
  citationHighlight: {
    backgroundColor: '#FFDBCA',
    color: Colors.burntTerracotta,
    fontWeight: '700',
  },
  folioFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderTopWidth: 1,
    borderTopColor: Colors.border,
    marginTop: 24,
    paddingTop: 10,
  },
  folioFooterLeft: {
    fontSize: 9,
    fontFamily: 'monospace',
    color: Colors.mutedBrown,
  },
  folioFooterRight: {
    fontSize: 9,
    fontFamily: 'monospace',
    color: Colors.burntTerracotta,
    fontWeight: '600',
  },
});
